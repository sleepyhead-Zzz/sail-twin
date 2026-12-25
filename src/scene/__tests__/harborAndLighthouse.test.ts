import { createElement } from "react";
import { useTexture } from "@react-three/drei";
import { act } from "@react-three/fiber";
import {
  Box3,
  BufferGeometry,
  ClampToEdgeWrapping,
  Group,
  Material,
  Mesh,
  MeshStandardMaterial,
  NoColorSpace,
  PointLight,
  RepeatWrapping,
  SRGBColorSpace,
  ShaderMaterial,
  Texture,
  TextureLoader,
  Vector2,
  Vector3,
  type Object3D,
} from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_COURSE_SPEC, type WeatherPresetId } from "@/contracts";
import { getCoursePreset, getObstacleCollisionPaddingM } from "@/domain";
import { useAppStore } from "@/store";
import { NavigationLights, computeNavLightLevel } from "../boat/NavigationLights";
import { VESSEL_VISUALS } from "../boat/vesselVisuals";
import { WEATHER_PRESETS, atmosphereUniforms } from "../sky/atmosphere";
import {
  HARBOR_PBR_TEXTURE_URLS,
  NearshoreHarbor,
  buildBreakwaterArmorGeometry,
  computeLighthouseBeamStrength,
  resolveHarborLighthousePose,
} from "../world/harbor/NearshoreHarbor";
import {
  createBreakwaterParts,
  createChannelPostParts,
  createLighthouseGeometries,
  createPierParts,
} from "../world/harbor/geometries";
import { mountHeadlessR3f } from "./helpers/headlessR3f";

const harbor = getCoursePreset("nearshore-harbor");
const westBreakwater = harbor.obstacles.find(({ id }) => id === "bw-west")!;
const textureUrls = Object.values(HARBOR_PBR_TEXTURE_URLS);

function verticesOf(geometry: BufferGeometry): Vector3[] {
  const position = geometry.getAttribute("position");
  return Array.from({ length: position.count }, (_, i) =>
    new Vector3().fromBufferAttribute(position, i),
  );
}

describe("harbor photographs", () => {
  it("ships each of the 10 PBR maps on disk", () => {
    expect(new Set(textureUrls).size).toBe(10);
    const filesOnDisk = Object.keys(import.meta.glob("/public/textures/*"));
    for (const url of textureUrls) expect(filesOnDisk).toContain(`/public${url}`);
  });
});

describe("breakwater armor", () => {
  const geometry = buildBreakwaterArmorGeometry(120, 7, 12);
  const vertices = verticesOf(geometry);
  const index = geometry.getIndex()!;
  const ringAt = (y: number) => new Box3().setFromPoints(vertices.filter((v) => v.y === y));

  it("has finite positions, normals, UVs and colours on a real surface", () => {
    expect(index.count / 3).toBeGreaterThan(1000);
    for (const name of ["position", "normal", "uv", "color"]) {
      expect([...geometry.getAttribute(name).array].every(Number.isFinite), name).toBe(true);
    }
    // Every triangle is drawn exactly once, as either dry or wet stone.
    expect(geometry.groups.map((g) => g.materialIndex).toSorted()).toEqual([0, 1]);
    expect(geometry.groups.reduce((sum, g) => sum + g.count, 0)).toBe(index.count);
  });

  it("stands on the collider footprint and tapers inwards to the crown", () => {
    const base = ringAt(-3.5).getSize(new Vector3());
    const crown = ringAt(3.5).getSize(new Vector3());
    expect(base.x).toBeGreaterThan(119);
    expect(base.z).toBeGreaterThan(11);
    expect(crown.x).toBeLessThan(base.x - 0.2);
    expect(crown.z).toBeLessThan(base.z - 2);
    // A boat is stopped at the footprint, so rock beyond it would cut into the hull.
    for (const { x, y, z } of vertices) {
      expect(Math.abs(x)).toBeLessThanOrEqual(60 + 1e-4);
      expect(Math.abs(y)).toBeLessThanOrEqual(3.5 + 1e-4);
      expect(Math.abs(z)).toBeLessThanOrEqual(6 + 1e-4);
    }
  });

  it("carves the same uneven rock face every time, with all of it facing outwards", () => {
    const flank = vertices.filter((v) => v.y === -3.5 && Math.abs(v.x) < 50 && v.z > 0);
    const depths = flank.map((v) => v.z);
    expect(Math.max(...depths) - Math.min(...depths)).toBeGreaterThan(0.12);
    expect(buildBreakwaterArmorGeometry(120, 7, 12).toJSON().data).toEqual(geometry.toJSON().data);

    const normal = geometry.getAttribute("normal");
    for (const [i, { x, z }] of vertices.entries()) {
      // Outwards from the nearest point of the breakwater's long axis.
      const outward = new Vector3(x - Math.max(-54, Math.min(54, x)), 0, z);
      expect(new Vector3().fromBufferAttribute(normal, i).dot(outward)).toBeGreaterThan(0);
    }
  });

  it("lays the stone photograph at one true scale, without stretching it", () => {
    const uv = geometry.getAttribute("uv");
    const uvAt = (i: number) => new Vector2(uv.getX(i), uv.getY(i));
    // World metres that one tile covers along each of the photograph's axes, for every triangle.
    const [alongU, alongV]: [number[], number[]] = [[], []];
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      const e1 = vertices[b]!.clone().sub(vertices[a]!);
      const e2 = vertices[c]!.clone().sub(vertices[a]!);
      const d1 = uvAt(b).sub(uvAt(a));
      const d2 = uvAt(c).sub(uvAt(a));
      const area = Math.abs(d1.x * d2.y - d2.x * d1.y);
      alongU.push(e1.clone().multiplyScalar(d2.y).addScaledVector(e2, -d1.y).length() / area);
      alongV.push(e2.clone().multiplyScalar(d1.x).addScaledVector(e1, -d2.x).length() / area);
    }
    for (const sizesM of [alongU, alongV]) {
      const sorted = sizesM.toSorted((a, b) => a - b);
      const median = sorted[sorted.length >> 1]!;
      expect(Math.abs(median - 4.5)).toBeLessThan(0.2);
      // Dents tilt some rock away from the picture, but never far enough to double its scale.
      expect(sorted[0]!).toBeGreaterThan(median / 2);
      expect(sorted.at(-1)!).toBeLessThan(median * 2);
    }
  });
});

describe("harbor lighthouse pose", () => {
  it("stands on the channel end of the west breakwater, clear of the entrance", () => {
    const pose = resolveHarborLighthousePose(harbor.obstacles)!;
    expect(pose).toEqual({ x: -29.5, y: 4.25, z: 0 });
    expect(pose.x).toBeLessThanOrEqual(-28);
    expect(pose.x).toBeGreaterThan(-148);
    expect(Math.abs(pose.z)).toBeLessThanOrEqual(6);
    expect(Math.abs(pose.x)).toBeGreaterThan(18);
  });

  it("follows a turned breakwater, whose clockwise yaw swings its east end south", () => {
    const turned = { ...westBreakwater, yawRad: Math.PI / 2 };
    const pose = resolveHarborLighthousePose([turned])!;
    expect(pose.x).toBeCloseTo(-88, 10);
    expect(pose.z).toBeCloseTo(58.5, 10);
  });

  it("is absent from every course without that breakwater", () => {
    const withoutIt = harbor.obstacles.filter(({ id }) => id !== "bw-west");
    expect(resolveHarborLighthousePose(withoutIt)).toBeNull();
    expect(resolveHarborLighthousePose(getCoursePreset("windward-leeward").obstacles)).toBeNull();
    expect(resolveHarborLighthousePose(DEFAULT_COURSE_SPEC.obstacles)).toBeNull();
  });
});

describe("lighthouse beam strength", () => {
  it("sweeps hardest at dusk, glints at golden hour and stays dark at midday", () => {
    const presets: readonly WeatherPresetId[] = ["midday", "golden", "squall", "dusk"];
    const levels = presets.map(computeLighthouseBeamStrength);
    for (const level of levels) {
      expect(Number.isFinite(level)).toBe(true);
      expect(level).toBeGreaterThanOrEqual(0);
      expect(level).toBeLessThanOrEqual(1);
    }
    const [midday, golden, squall, dusk] = levels as [number, number, number, number];
    expect(midday).toBe(0);
    expect(golden).toBeGreaterThan(midday);
    expect(squall).toBeGreaterThan(golden);
    expect(dusk).toBeGreaterThan(squall);
  });
});

describe("NearshoreHarbor scene", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useAppStore.setState(useAppStore.getInitialState(), true);
    for (const url of textureUrls) useTexture.clear(url);
  });

  async function renderHarbor(weatherPreset: WeatherPresetId) {
    const requests = new Map<string, () => Texture>();
    vi.spyOn(TextureLoader.prototype, "load").mockImplementation((url, onLoad) => {
      const texture = new Texture<HTMLImageElement>();
      requests.set(url, () => {
        onLoad?.(texture);
        return texture;
      });
      return texture;
    });
    useAppStore.setState({ activeCourse: harbor, mode: "simulation", weatherPreset });
    const mounted = await mountHeadlessR3f(createElement(NearshoreHarbor), {
      Group,
      Mesh,
      PointLight,
    });
    return {
      mounted,
      scene: mounted.scene,
      advance: mounted.store.getState().advance,
      requests,
    };
  }

  function meshesIn(parent: Object3D): Mesh[] {
    const meshes: Mesh[] = [];
    parent.traverse((child) => {
      if (child instanceof Mesh) meshes.push(child);
    });
    return meshes;
  }

  /** World bounds of everything solid. Foam and light beams are shaders that nothing can hit. */
  function solidBounds(parent: Object3D): Box3 {
    parent.updateWorldMatrix(true, true);
    const box = new Box3();
    for (const mesh of meshesIn(parent)) {
      if (!(mesh.material instanceof ShaderMaterial)) box.expandByObject(mesh, true);
    }
    return box;
  }

  it("keeps every structure inside the collider that stops the boat", async () => {
    const { mounted, scene } = await renderHarbor("golden");
    const drawn = scene.getObjectByName("NearshoreHarborRoot")!.children;
    expect(drawn).toHaveLength(harbor.obstacles.length);
    for (const [i, obstacle] of harbor.obstacles.entries()) {
      const { min, max } = solidBounds(drawn[i]!);
      const reach = getObstacleCollisionPaddingM(obstacle) + 1e-3;
      expect(max.x - obstacle.x, obstacle.id).toBeLessThanOrEqual(obstacle.halfWidthM + reach);
      expect(obstacle.x - min.x, obstacle.id).toBeLessThanOrEqual(obstacle.halfWidthM + reach);
      expect(max.z - obstacle.z, obstacle.id).toBeLessThanOrEqual(obstacle.halfLengthM + reach);
      expect(obstacle.z - min.z, obstacle.id).toBeLessThanOrEqual(obstacle.halfLengthM + reach);
    }

    // The lighthouse has no collider of its own, so nothing may hang over the breakwater's edge.
    const { min, max } = solidBounds(scene.getObjectByName("harbor-lighthouse")!);
    expect(max.x).toBeLessThanOrEqual(-28);
    expect(max.x - min.x).toBeGreaterThan(2);
    expect(Math.max(max.z, -min.z)).toBeLessThanOrEqual(6);
    expect(max.y).toBeGreaterThan(12);

    // Nothing blocks the way where the west breakwater's crown joins its arm's.
    const walkway = new Box3(new Vector3(-144, 4.5, 0), new Vector3(-140, 6, 20));
    const inTheWay = meshesIn(scene).flatMap((mesh) =>
      verticesOf(mesh.geometry).filter((v) =>
        walkway.containsPoint(v.applyMatrix4(mesh.matrixWorld)),
      ),
    );
    expect(inTheWay).toEqual([]);
    await mounted.unmount();
  });

  it("draws with neutral stand-ins at once, then swaps in each photograph without a recompile", async () => {
    const { mounted, scene, requests } = await renderHarbor("golden");
    const materials = new Set(
      meshesIn(scene)
        .flatMap(({ material }) => material)
        .filter((m) => m instanceof MeshStandardMaterial),
    );
    const slots = ["map", "normalMap", "roughnessMap"] as const;
    const boundSlots = (texture: Texture) =>
      slots.filter((slot) => [...materials].some((m) => m[slot] === texture));
    const filledSlots = () => [...materials].map((m) => slots.map((slot) => m[slot] !== null));
    const versions = () => [...materials].map((m) => m.version);
    const [filledAtFirst, versionsAtFirst] = [filledSlots(), versions()];

    for (const url of textureUrls) {
      let texture!: Texture;
      await act(async () => {
        texture = requests.get(url)!();
      });
      const slot = /_(albedo|normal|roughness)\.webp$/.exec(url)![1]!;
      expect(boundSlots(texture), url).toEqual([slot === "albedo" ? "map" : `${slot}Map`]);
      expect(texture, url).toMatchObject({
        colorSpace: slot === "albedo" ? SRGBColorSpace : NoColorSpace,
        wrapS: RepeatWrapping,
        // The tower's painted bands climb it once; everything else tiles both ways.
        wrapT: url.includes("lighthouse_tower") ? ClampToEdgeWrapping : RepeatWrapping,
        anisotropy: 8,
      });
    }
    // three.js compiles a slot in or out, so an empty one filled later would stall a frame.
    expect(filledSlots()).toEqual(filledAtFirst);
    expect(versions()).toEqual(versionsAtFirst);
    await mounted.unmount();
  });

  it("turns the lamp and pulses the beacons after dark, and rests by day", async () => {
    const { mounted, scene, advance } = await renderHarbor("dusk");
    const optic = scene.getObjectByName("harbor-lighthouse-optic")!;
    const beam = meshesIn(optic).find(({ material }) => material instanceof ShaderMaterial)!;
    const beaconLight = scene
      .getObjectByName("harbor-beacon-post-entrance-port")!
      .getObjectByProperty("isPointLight", true) as PointLight;
    const lightCount = scene.getObjectsByProperty("isPointLight", true).length;
    const levels: number[] = [];
    const turns: number[] = [];
    for (let frame = 1; frame <= 60; frame++) {
      advance(frame / 10);
      levels.push(beaconLight.intensity);
      turns.push(optic.rotation.y);
    }
    expect(beam.visible).toBe(true);
    expect((beam.material as ShaderMaterial).uniforms.uBeamStrength!.value).toBeCloseTo(1, 3);
    // Two opposed beams make a slow steady sweep, never faster than a turn in five seconds.
    const steps = turns.slice(1).map((turn, i) => (turn - turns[i]! + 2 * Math.PI) % (2 * Math.PI));
    expect(Math.min(...steps)).toBeCloseTo(Math.max(...steps), 6);
    expect(steps[0]! * 10).toBeGreaterThan(0.2);
    expect(steps[0]! * 10).toBeLessThan((2 * Math.PI) / 5);
    expect(Math.max(...levels)).toBeGreaterThan(1.5 * Math.min(...levels));
    expect(Math.min(...levels)).toBeGreaterThan(0);

    await act(async () => useAppStore.setState({ weatherPreset: "midday" }));
    for (let frame = 1; frame <= 60; frame++) advance(6 + frame / 10);
    expect(beam.visible).toBe(false);
    // Dark, but still there: a light that comes and goes makes every lit material recompile.
    const resting = scene.getObjectsByProperty("isPointLight", true) as PointLight[];
    expect(resting).toHaveLength(lightCount);
    for (const light of resting) expect(light.intensity).toBe(0);
    await mounted.unmount();
  });

  it("disposes every intermediate and cloned BufferGeometry during harbor & lighthouse construction", () => {
    const disposeSpy = vi.spyOn(BufferGeometry.prototype, "dispose");

    const breakwater = harbor.obstacles.find((o) => o.kind === "breakwater")!;
    const pier = harbor.obstacles.find((o) => o.kind === "pier" || o.kind === "dock")!;
    const post = harbor.obstacles.find((o) => o.kind === "channel-post")!;

    disposeSpy.mockClear();
    const bwParts = createBreakwaterParts(breakwater, harbor.obstacles);
    const bwIntermediateDisposals = disposeSpy.mock.calls.length;
    expect(bwIntermediateDisposals).toBeGreaterThan(2);
    bwParts.dispose();

    disposeSpy.mockClear();
    const pierParts = createPierParts(pier);
    const pierIntermediateDisposals = disposeSpy.mock.calls.length;
    expect(pierIntermediateDisposals).toBeGreaterThan(5);
    pierParts.dispose();

    disposeSpy.mockClear();
    const postParts = createChannelPostParts(post);
    const postIntermediateDisposals = disposeSpy.mock.calls.length;
    expect(postIntermediateDisposals).toBeGreaterThan(8);
    postParts.dispose();

    disposeSpy.mockClear();
    const lhGeoms = createLighthouseGeometries(-4.25);
    const lhIntermediateDisposals = disposeSpy.mock.calls.length;
    expect(lhIntermediateDisposals).toBeGreaterThan(20);
    for (const geom of Object.values(lhGeoms)) geom.dispose();
  });

  it("gives channel posts of the same color independent lantern materials without cross-post mutation", async () => {
    const basePost = harbor.obstacles.find((o) => o.kind === "channel-post")!;
    const twoRedPostsCourse = {
      ...harbor,
      obstacles: [
        {
          ...basePost,
          id: "post-red-alpha",
          beaconColor: "red" as const,
          x: -20,
          center: { ...basePost.center, x: -20 },
        },
        {
          ...basePost,
          id: "post-red-beta",
          beaconColor: "red" as const,
          x: 20,
          center: { ...basePost.center, x: 20 },
        },
      ],
    };

    vi.spyOn(TextureLoader.prototype, "load").mockImplementation(
      () => new Texture<HTMLImageElement>(),
    );
    useAppStore.setState({
      activeCourse: twoRedPostsCourse,
      mode: "simulation",
      weatherPreset: "dusk",
    });

    const mounted = await mountHeadlessR3f(createElement(NearshoreHarbor), {
      Group,
      Mesh,
      PointLight,
    });
    const { scene } = mounted;
    const { advance } = mounted.store.getState();
    const postA = scene.getObjectByName("harbor-beacon-post-red-alpha")!;
    const postB = scene.getObjectByName("harbor-beacon-post-red-beta")!;
    const lanternA = postA.getObjectByName("harbor-beacon-lantern") as Mesh;
    const lanternB = postB.getObjectByName("harbor-beacon-lantern") as Mesh;
    const matA = lanternA.material as MeshStandardMaterial;
    const matB = lanternB.material as MeshStandardMaterial;
    expect(matA).not.toBe(matB);

    const lightA = postA.getObjectByProperty("isPointLight", true) as PointLight;
    const lightB = postB.getObjectByProperty("isPointLight", true) as PointLight;

    advance(0.1);
    expect(matA.emissiveIntensity).toBeCloseTo(0.35 + (2 / 6.5) * lightA.intensity, 6);
    expect(matB.emissiveIntensity).toBeCloseTo(0.35 + (2 / 6.5) * lightB.intensity, 6);
    expect(matA.emissiveIntensity).not.toBeCloseTo(matB.emissiveIntensity, 3);

    const disposeA = vi.spyOn(matA, "dispose");
    const disposeB = vi.spyOn(matB, "dispose");
    await mounted.unmount();
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it("allocates zero harbor GPU resources while inactive", async () => {
    const loadSpy = vi
      .spyOn(TextureLoader.prototype, "load")
      .mockImplementation(() => new Texture<HTMLImageElement>());
    const geomDisposeSpy = vi.spyOn(BufferGeometry.prototype, "dispose");
    const matDisposeSpy = vi.spyOn(Material.prototype, "dispose");

    // On an open-water course, NearshoreHarbor should allocate no GPU assets.
    useAppStore.setState({
      activeCourse: getCoursePreset("windward-leeward"),
      mode: "simulation",
      weatherPreset: "midday",
    });
    const mounted = await mountHeadlessR3f(createElement(NearshoreHarbor), {
      Group,
      Mesh,
      PointLight,
    });
    expect(mounted.scene.getObjectByName("NearshoreHarborRoot")).toBeUndefined();
    expect(loadSpy).not.toHaveBeenCalled();

    // Unmounting while inactive should have zero materials/geometries to dispose.
    geomDisposeSpy.mockClear();
    matDisposeSpy.mockClear();
    await mounted.unmount();
    expect(geomDisposeSpy).not.toHaveBeenCalled();
    expect(matDisposeSpy).not.toHaveBeenCalled();
  });
});

describe("NavigationLights", () => {
  afterEach(() => {
    atmosphereUniforms.uniforms.uNightMix.value = 0;
    atmosphereUniforms.uniforms.uOvercast.value = 0;
    vi.unstubAllGlobals();
  });

  it("burns fully at night, partly in a squall and not by day", () => {
    const levelIn = (id: WeatherPresetId) =>
      computeNavLightLevel(WEATHER_PRESETS[id].nightMix, WEATHER_PRESETS[id].overcast);
    expect(levelIn("midday")).toBe(0);
    expect(levelIn("golden")).toBe(0);
    expect(levelIn("squall")).toBeGreaterThan(0.2);
    expect(levelIn("dusk")).toBeCloseTo(1, 1);
  });

  it("dims its lamps instead of removing them, so no material recompiles at nightfall", async () => {
    const fittings = VESSEL_VISUALS["racer-11m"].fittings;
    const mounted = await mountHeadlessR3f(
      createElement(NavigationLights, { fittings, mastZ: 0 }),
      {
        Group,
        Mesh,
        PointLight,
      },
    );
    const lights = mounted.scene.getObjectsByProperty("isPointLight", true) as PointLight[];
    expect(lights.length).toBeGreaterThan(0);
    atmosphereUniforms.uniforms.uNightMix.value = 0;
    atmosphereUniforms.uniforms.uOvercast.value = 0;
    await mounted.advance(0.1);
    for (const light of lights) expect(light.intensity).toBe(0);
    atmosphereUniforms.uniforms.uNightMix.value = 1;
    await mounted.advance(0.2);
    for (const light of lights) expect(light.intensity).toBeGreaterThan(0);
    expect(mounted.scene.getObjectsByProperty("isPointLight", true)).toEqual(lights);
    await mounted.unmount();
  });
});
