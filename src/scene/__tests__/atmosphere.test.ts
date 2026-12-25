import { createElement } from "react";
import { useTexture } from "@react-three/drei";
import { act } from "@react-three/fiber";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ClampToEdgeWrapping,
  Euler,
  MathUtils,
  Mesh,
  RepeatWrapping,
  SRGBColorSpace,
  SphereGeometry,
  Texture,
  TextureLoader,
  Vector3,
  Vector4,
  type WebGLCubeRenderTarget,
} from "three";
import { DEFAULT_COURSE_SPEC, DEG_TO_RAD, RAD_TO_DEG, type WeatherPresetId } from "@/contracts";
import { COURSE_PRESETS, headingToForwardXZ } from "@/domain";
import { getGraphicsQualityProfile } from "../SceneRoot";
import { rainCountForQuality, visibleRainCount } from "../effects/WeatherRain";
import {
  SKY_CLOUD_TEXTURE_URLS,
  SKY_FRAGMENT_GLSL,
  SkyDome,
  computeCloudBlendWeights,
  createSkyAssets,
} from "../sky/SkyDome";
import { createEnvironmentLibrary } from "../sky/SkyLight";
import { shadowMapSizeForQuality } from "../sky/SunLight";
import {
  FOG_DENSITY,
  HDRI_YAW_RAD,
  SKY_GLSL,
  SUN_DIRECTION,
  WEATHER_PRESETS,
  createAtmosphereUniforms,
  getWeatherAtmosphere,
} from "../sky/atmosphere";
import { CLOUD_GLSL, CLOUD_ORDER, SKY_CLOUD_LOOKS, skyClouds } from "../sky/clouds";
import {
  DISTANT_LIGHTHOUSE_POS,
  buildDistantCoastlineGeometry,
  computeCoastRetreat,
  computeDistantBeaconStrength,
} from "../world/DistantCoastline";
import { createHeadlessR3fRoot } from "./helpers/headlessR3f";

const allPresets: readonly WeatherPresetId[] = ["midday", "golden", "squall", "dusk"];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("golden-hour sky", () => {
  it("keeps the sun low, and turns the HDRI glow to the same bearing", () => {
    const elevationDeg = Math.asin(SUN_DIRECTION.y) * RAD_TO_DEG;
    // Low enough for a long glitter path, high enough to light the deck.
    expect(elevationDeg).toBeGreaterThanOrEqual(9);
    expect(elevationDeg).toBeLessThanOrEqual(12);

    // The brightest texel of ocean_golden.hdr lies at 130.6 degrees.
    const { x, z } = headingToForwardXZ(130.6 * DEG_TO_RAD);
    const glow = new Vector3(x, 0, z).applyEuler(new Euler(0, HDRI_YAW_RAD, 0));
    const sun = SUN_DIRECTION.clone().setY(0).normalize();
    expect(glow.dot(sun)).toBeCloseTo(1, 10);
  });

  it("never raises a negative base to a power on the far side from the sun", () => {
    // pow(x < 0) is undefined in GLSL. Many GPUs return NaN, which bloom smears over the screen.
    const source = /float warmth = (.*);/.exec(SKY_GLSL)![1]!;
    const warmth = new Function("azimuth", "pow", "max", `return ${source};`);
    const strictPow = (base: number, exponent: number) => {
      expect(base).toBeGreaterThanOrEqual(0);
      return base ** exponent;
    };
    // Two unit vectors normalized in 32-bit floats can have a dot product one step past -1.
    const pastOpposite = -1 - 2 ** -23;
    for (const azimuth of [pastOpposite, -1, 0, 1]) {
      expect(warmth(azimuth, strictPow, Math.max)).toBeGreaterThan(0);
    }
    expect(warmth(1, strictPow, Math.max)).toBeCloseTo(1, 10);
  });

  it("gives haze a horizon direction even straight below the camera", () => {
    // normalize(vec3(0)) is undefined too, and an overhead camera sees its own nadir.
    const [, y] = /skyRadiance\(normalize\(vec3\(-view\.x, ([^,]+), -view\.z\)\)\)/.exec(SKY_GLSL)!;
    expect(Number(y)).toBeGreaterThan(0);
    expect(Number(y)).toBeLessThan(0.01);
  });
});

describe("dynamic 4-weather presets & quality profiles", () => {
  it("defines distinct, physically coherent atmosphere specs for midday, golden, squall, and dusk", () => {
    for (const id of allPresets) {
      const spec = getWeatherAtmosphere(id);
      expect(spec.id).toBe(id);
      expect(spec.sunDirection.length()).toBeCloseTo(1, 6);
      expect(spec.fogDensity).toBeGreaterThan(0);
    }

    expect(WEATHER_PRESETS.midday.sunElevationDeg).toBeGreaterThan(50);
    expect(WEATHER_PRESETS.midday.sunIntensity).toBeGreaterThan(
      WEATHER_PRESETS.golden.sunIntensity,
    );
    expect(WEATHER_PRESETS.golden.fogDensity).toBe(FOG_DENSITY);
    expect(WEATHER_PRESETS.golden.sunDirection.distanceTo(SUN_DIRECTION)).toBeLessThan(1e-6);

    expect(WEATHER_PRESETS.squall.overcast).toBeGreaterThan(0.7);
    expect(WEATHER_PRESETS.squall.rainIntensity).toBe(1);
    expect(WEATHER_PRESETS.squall.fogDensity).toBeGreaterThan(
      WEATHER_PRESETS.golden.fogDensity * 2,
    );
    expect(WEATHER_PRESETS.squall.navLightsActive).toBe(true);

    expect(WEATHER_PRESETS.dusk.nightMix).toBeGreaterThan(0.85);
    expect(WEATHER_PRESETS.dusk.navLightsActive).toBe(true);
    expect(WEATHER_PRESETS.dusk.navLightStrength).toBe(1);
    expect(WEATHER_PRESETS.midday.navLightsActive).toBe(false);
    expect(WEATHER_PRESETS.golden.navLightsActive).toBe(false);
  });

  it("smoothly transitions atmosphere uniforms across all 4 weather presets with unit sun vector", () => {
    const atmo = createAtmosphereUniforms("golden");
    for (const target of ["dusk", "squall", "midday", "golden"] as const) {
      for (let i = 0; i < 180; i++) {
        atmo.update(target, 1 / 60);
        expect(atmo.uniforms.uSunDir.value.length()).toBeCloseTo(1, 5);
        expect(Number.isFinite(atmo.uniforms.uFogDensity.value)).toBe(true);
      }
      const spec = getWeatherAtmosphere(target);
      expect(atmo.uniforms.uSunDir.value.distanceTo(spec.sunDirection)).toBeLessThan(0.02);
      expect(atmo.uniforms.uFogDensity.value).toBeCloseTo(spec.fogDensity, 4);
      expect(atmo.uniforms.uNightMix.value).toBeCloseTo(spec.nightMix, 2);
      expect(atmo.uniforms.uOvercast.value).toBeCloseTo(spec.overcast, 2);
    }
  });

  it("scales graphics quality tiers monotonically across DPR, shadows, bloom/MSAA, and rain", () => {
    const low = getGraphicsQualityProfile("low");
    const med = getGraphicsQualityProfile("medium");
    const high = getGraphicsQualityProfile("high");

    expect(low.dpr).toBe(1);
    expect(low.enableBloom).toBe(false);
    expect(low.composerMultisampling).toBe(0);
    expect(med.dpr).toEqual([1, 1.5]);
    expect(med.enableBloom).toBe(true);
    // Low has no MSAA, so its composer runs FXAA instead.
    expect(med.composerMultisampling).toBe(2);
    expect(high.dpr).toEqual([1, 2]);
    expect(high.enableBloom).toBe(true);
    expect(high.composerMultisampling).toBe(4);

    expect(shadowMapSizeForQuality("low")).toBe(512);
    expect(shadowMapSizeForQuality("medium")).toBe(1024);
    expect(shadowMapSizeForQuality("high")).toBe(2048);

    expect(rainCountForQuality("low")).toBeLessThan(rainCountForQuality("medium"));
    expect(rainCountForQuality("medium")).toBeLessThan(rainCountForQuality("high"));
  });

  it("draws no rain in dry weather and fills in as the squall arrives", () => {
    expect(visibleRainCount("high", 0)).toBe(0);
    expect(visibleRainCount("high", 0.5)).toBe(rainCountForQuality("high") / 2);
    expect(visibleRainCount("high", 1)).toBe(rainCountForQuality("high"));
  });
});

/** Runs the dome shader's own `float name = ...;` expression for one sky direction. */
function evalSkyFloat(name: string, dir: Vector3): number {
  const source = new RegExp(`float ${name} = (.*);`).exec(SKY_FRAGMENT_GLSL)![1]!;
  const scope = {
    dir,
    uCloudDrift: 0,
    PI: Math.PI,
    TAU: Math.PI * 2,
    atan: Math.atan2,
    asin: Math.asin,
    clamp: MathUtils.clamp,
    fract: (x: number) => x - Math.floor(x),
    smoothstep: (min: number, max: number, x: number) => MathUtils.smoothstep(x, min, max),
  };
  return new Function(...Object.keys(scope), `return ${source};`)(...Object.values(scope));
}

function skyDirection(elevationDeg: number, bearingDeg = 0): Vector3 {
  const { x, z } = headingToForwardXZ(bearingDeg * DEG_TO_RAD);
  const level = Math.cos(elevationDeg * DEG_TO_RAD);
  return new Vector3(x * level, Math.sin(elevationDeg * DEG_TO_RAD), z * level);
}

describe("photographic cloud panoramas", () => {
  it("ships a separate panorama on disk for every weather preset", () => {
    expect(Object.keys(SKY_CLOUD_TEXTURE_URLS).toSorted()).toEqual(allPresets.toSorted());
    expect(new Set(Object.values(SKY_CLOUD_TEXTURE_URLS)).size).toBe(allPresets.length);
    const filesOnDisk = Object.keys(import.meta.glob("/public/textures/*"));
    for (const url of Object.values(SKY_CLOUD_TEXTURE_URLS)) {
      expect(filesOnDisk).toContain(`/public${url}`);
    }
  });

  it("feeds every uniform the dome shader declares, live and baked", () => {
    const declared = [...SKY_FRAGMENT_GLSL.matchAll(/^uniform \w+ (\w+)/gm)].map((m) => m[1]!);
    expect(declared).toEqual(
      expect.arrayContaining(["uCloudMaps", "uCloudBlend", "uCloudLoaded", "uCloudDrift"]),
    );
    for (const sky of [createSkyAssets(), createSkyAssets("midday")]) {
      expect(Object.keys(sky.material.uniforms)).toEqual(expect.arrayContaining(declared));
      // Nothing has loaded yet, so no placeholder texel may reach the screen.
      expect(sky.material.uniforms.uCloudLoaded!.value).toEqual(new Vector4(0, 0, 0, 0));
    }
    // A baked dome shows its own weather alone, and never drifts.
    const { uCloudBlend, uCloudDrift } = createSkyAssets("midday").material.uniforms;
    expect(uCloudBlend!.value).toEqual(new Vector4(1, 0, 0, 0));
    expect(uCloudDrift!.value).toBe(0);
  });

  it("reads panoramas upright, by true elevation, with north at mid-width", () => {
    expect(evalSkyFloat("u", skyDirection(10, 0))).toBeCloseTo(0.5, 6);
    expect(evalSkyFloat("u", skyDirection(10, 90))).toBeCloseTo(0.75, 6);
    expect(evalSkyFloat("u", skyDirection(10, 270))).toBeCloseTo(0.25, 6);
    // Rows are flipped on upload: v = 0 is the horizon at the image's foot, v = 1 the zenith.
    expect(evalSkyFloat("v", skyDirection(0))).toBe(0);
    expect(evalSkyFloat("v", skyDirection(45))).toBeCloseTo(0.5, 6);
    expect(evalSkyFloat("v", skyDirection(90))).toBeCloseTo(1, 6);
  });

  it("hands the horizon to skyRadiance alone, where sea haze samples it", () => {
    const [, hazeY] = /skyRadiance\(normalize\(vec3\(-view\.x, ([^,]+), -view\.z\)\)\)/.exec(
      SKY_GLSL,
    )!;
    for (const y of [-1, 0, Number(hazeY), 0.015]) {
      expect(evalSkyFloat("cloudFade", new Vector3(1, y, 0))).toBe(0);
    }
    expect(evalSkyFloat("cloudFade", new Vector3(1, 0.05, 0))).toBeGreaterThan(0);
    expect(evalSkyFloat("cloudFade", new Vector3(1, 0.14, 0))).toBe(1);
    // The fade must scale every weather's cover, and a zero fade must leave the colour untouched.
    expect(CLOUD_GLSL).toContain("vec4 weight = uCloudBlend * uCloudLoaded * cloudFade;");
    expect(SKY_FRAGMENT_GLSL).toContain("if (weight.x + weight.y + weight.z + weight.w > 0.0) {");
  });

  it("keeps dusk wisps low, so the starfield overhead stays crisp", () => {
    expect(evalSkyFloat("wispFade", new Vector3(1, 0.1, 0))).toBe(1);
    for (const y of [0.35, 0.6, 1]) {
      expect(evalSkyFloat("wispFade", new Vector3(0, y, 0))).toBe(0);
    }
    expect(SKY_FRAGMENT_GLSL).toContain("weight.w *= wispFade;");
    expect(SKY_FRAGMENT_GLSL.match(/evalStarLayer\(skyUv/g)).toHaveLength(2);
  });

  it("keeps full-white cloud below the 1.15 bloom threshold in every weather", () => {
    for (const preset of allPresets) {
      const { exposure, cover, matte } = SKY_CLOUD_LOOKS[preset];
      expect(exposure).toBeGreaterThan(0);
      expect(exposure).toBeLessThanOrEqual(1.15);
      expect(cover[0]).toBeGreaterThanOrEqual(0);
      expect(cover[1]).toBeGreaterThanOrEqual(cover[0]);
      expect(cover[1]).toBeLessThanOrEqual(1);
      expect(matte[0]).toBeLessThan(matte[1]);
    }
  });

  it("cross-fades in step with the atmosphere, and always sums to one weather", () => {
    const atmosphere = createAtmosphereUniforms("golden");
    const weights = new Vector4(0, 1, 0, 0);
    // The last step is a tab waking up after minutes in the background.
    for (const deltaSec of [1 / 60, 1 / 60, 0.1, 0, 300]) {
      atmosphere.update("dusk", deltaSec);
      computeCloudBlendWeights(weights, "dusk", deltaSec);
      const progress = atmosphere.uniforms.uNightMix.value / WEATHER_PRESETS.dusk.nightMix;
      expect(weights.w).toBeCloseTo(progress, 10);
      expect(weights.y).toBeCloseTo(1 - progress, 10);
      expect(weights.x + weights.y + weights.z + weights.w).toBeCloseTo(1, 10);
    }
    expect(weights.w).toBeGreaterThan(0.5);
  });

  it("shows each panorama as it arrives, upright and seamless around the horizon", async () => {
    const requests = new Map<string, () => Texture>();
    vi.spyOn(TextureLoader.prototype, "load").mockImplementation((url, onLoad) => {
      const texture = new Texture<HTMLImageElement>();
      requests.set(url, () => {
        onLoad?.(texture);
        return texture;
      });
      return texture;
    });
    const headless = await createHeadlessR3fRoot({ Mesh, SphereGeometry });
    await headless.render(createElement(SkyDome));
    expect(skyClouds.uCloudLoaded.value).toEqual(new Vector4(0, 0, 0, 0));
    for (const [index, preset] of CLOUD_ORDER.entries()) {
      let texture!: Texture;
      await act(async () => {
        texture = requests.get(SKY_CLOUD_TEXTURE_URLS[preset])!();
      });
      expect(skyClouds.uCloudLoaded.value.getComponent(index), preset).toBe(1);
      expect(skyClouds.uCloudMaps.value[index]).toBe(texture);
      expect(texture).toMatchObject({
        colorSpace: SRGBColorSpace,
        wrapS: RepeatWrapping,
        wrapT: ClampToEdgeWrapping,
        anisotropy: 4,
        flipY: true,
      });
    }
    await headless.unmount();
    expect(skyClouds.uCloudLoaded.value).toEqual(new Vector4(0, 0, 0, 0));
    for (const url of Object.values(SKY_CLOUD_TEXTURE_URLS)) useTexture.clear(url);
  });
});

describe("image-based light", () => {
  function createLibrary() {
    const live = new Set<object>();
    let bakeCount = 0;
    const bake = () => {
      bakeCount++;
      const target = { texture: new Texture(), dispose: () => live.delete(target) };
      live.add(target);
      return target as unknown as WebGLCubeRenderTarget;
    };
    const library = createEnvironmentLibrary({
      fromScene: bake,
      fromEquirectangular: bake,
      dispose() {},
    });
    return { library, live, bakes: () => bakeCount };
  }

  afterEach(() => {
    skyClouds.uCloudLoaded.value.set(0, 0, 0, 0);
  });

  it("bakes the current weather at once and the others one at a time while idle", () => {
    const { library, live, bakes } = createLibrary();
    library.advance("golden");
    expect(bakes()).toBe(1);
    let previous = 1;
    for (let frame = 0; frame < 200; frame++) {
      library.advance("golden");
      expect(bakes() - previous).toBeLessThanOrEqual(1);
      previous = bakes();
    }
    expect(bakes()).toBe(allPresets.length);
    // Every weather is ready, so switching between them never bakes again.
    for (const preset of allPresets) library.advance(preset);
    expect(bakes()).toBe(allPresets.length);
    library.dispose();
    expect(live.size).toBe(0);
  });

  it("bakes again once when a panorama or the golden photograph arrives late", () => {
    const { library, live, bakes } = createLibrary();
    expect(library.advance("dusk").complete).toBe(false);
    skyClouds.uCloudLoaded.value.setComponent(CLOUD_ORDER.indexOf("dusk"), 1);
    expect(library.advance("dusk").complete).toBe(true);
    library.advance("dusk");
    expect(bakes()).toBe(2);
    expect(live.size).toBe(1);

    expect(library.advance("golden").isPhotograph).toBe(false);
    library.setPhotograph(new Texture());
    expect(library.advance("golden").isPhotograph).toBe(true);
    library.advance("golden");
    expect(bakes()).toBe(4);
    library.dispose();
    expect(live.size).toBe(0);
  });
});

describe("distant coastline", () => {
  const geometry = buildDistantCoastlineGeometry();
  const position = geometry.getAttribute("position");
  const vertices = Array.from({ length: position.count }, (_, i) =>
    new Vector3().fromBufferAttribute(position, i),
  );

  it("is finite, under 1200 triangles, and never nearer than 800m", () => {
    expect(geometry.getIndex()!.count / 3).toBeLessThan(1200);
    for (const name of ["position", "normal"]) {
      expect([...geometry.getAttribute(name).array].every(Number.isFinite), name).toBe(true);
    }
    const radii = vertices.map(({ x, z }) => Math.hypot(x, z));
    expect(Math.min(...radii)).toBeGreaterThanOrEqual(800);
    expect(Math.max(...radii)).toBeLessThanOrEqual(1120);
    const heights = vertices.map(({ y }) => y);
    expect(Math.min(...heights)).toBe(-8);
    expect(Math.max(...heights)).toBeGreaterThan(60);
    expect(Math.max(...heights)).toBeLessThanOrEqual(78);
  });

  it("wraps the northern horizon and leaves one open vista to the south and southeast", () => {
    const bearings = vertices
      .map(({ x, z }) => (Math.atan2(x, -z) * RAD_TO_DEG + 360) % 360)
      .toSorted((a, b) => a - b);
    let gap = { widthDeg: 0, fromDeg: 0 };
    for (const [i, fromDeg] of bearings.entries()) {
      const widthDeg = (bearings[i + 1] ?? bearings[0]! + 360) - fromDeg;
      if (widthDeg > gap.widthDeg) gap = { widthDeg, fromDeg };
    }
    expect(360 - gap.widthDeg).toBeGreaterThanOrEqual(210);
    expect(360 - gap.widthDeg).toBeLessThanOrEqual(230);
    expect(gap.fromDeg).toBeLessThan(135);
    expect(gap.fromDeg + gap.widthDeg).toBeGreaterThan(200);
  });

  it("faces the sailing area, so back-face culling and sunlight both see its slopes", () => {
    const normal = geometry.getAttribute("normal");
    const facing = vertices.filter(
      (vertex, i) => new Vector3().fromBufferAttribute(normal, i).dot(vertex) < 0,
    );
    expect(facing.length / vertices.length).toBeGreaterThan(0.95);
  });

  it("founds the lighthouse on the northeast summit", () => {
    const { x, y, z } = DISTANT_LIGHTHOUSE_POS;
    expect([x, y, z].every(Number.isFinite)).toBe(true);
    expect(Math.hypot(x, z)).toBeGreaterThanOrEqual(800);
    const bearingDeg = Math.atan2(x, -z) * RAD_TO_DEG;
    expect(bearingDeg).toBeGreaterThan(22.5);
    expect(bearingDeg).toBeLessThan(67.5);

    const offset = (v: Vector3) => Math.hypot(v.x - x, v.z - z);
    const tower = vertices.filter((v) => offset(v) < 5).map((v) => v.y);
    const summit = vertices.filter((v) => offset(v) >= 5 && offset(v) < 40).map((v) => v.y);
    expect(Math.min(...tower)).toBeLessThan(Math.max(...summit));
    expect(Math.max(...summit)).toBeLessThan(y);
    expect(y).toBeLessThan(Math.max(...tower));
  });

  it("lights the beacon only at night and under storm cloud", () => {
    const strengthIn = (id: WeatherPresetId) =>
      computeDistantBeaconStrength(WEATHER_PRESETS[id].nightMix, WEATHER_PRESETS[id].overcast);
    expect(strengthIn("midday")).toBe(0);
    expect(strengthIn("golden")).toBe(0);
    for (const id of ["squall", "dusk"] as const) {
      expect(strengthIn(id)).toBeGreaterThan(0);
      expect(strengthIn(id)).toBeLessThanOrEqual(1);
    }
    // Both thresholds start from darkness, so a weather change never snaps the light on.
    expect(computeDistantBeaconStrength(0.25, 0.5)).toBe(0);
    expect(computeDistantBeaconStrength(0.26, 0)).toBeLessThan(0.01);
    expect(computeDistantBeaconStrength(0, 0.51)).toBeLessThan(0.01);
  });

  it("stays put inside every course, and backs away before a longer track runs aground", () => {
    for (const { boundary } of [DEFAULT_COURSE_SPEC, ...Object.values(COURSE_PRESETS)]) {
      const reachM = Math.hypot(boundary!.centerX, boundary!.centerZ) + boundary!.radiusM;
      expect(computeCoastRetreat(reachM, 0)).toBe(0);
    }
    for (const rangeM of [600, 900, 1_000, 40_000]) {
      for (let bearingDeg = 0; bearingDeg < 360; bearingDeg += 15) {
        const { x, z } = headingToForwardXZ(bearingDeg * DEG_TO_RAD);
        const retreat = computeCoastRetreat(x * rangeM, z * rangeM);
        const boatX = x * rangeM * (1 - retreat);
        const boatZ = z * rangeM * (1 - retreat);
        const nearest = Math.min(...vertices.map((v) => Math.hypot(v.x - boatX, v.z - boatZ)));
        expect(nearest).toBeGreaterThan(250);
      }
    }
  });
});
