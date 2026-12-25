import { describe, expect, it } from "vitest";
import {
  DEFAULT_SEA_STATE,
  SEA_STATE_PRESETS,
  createDefaultFieldProvenance,
  type SeaStateParams,
  type TelemetryDataset,
} from "@/contracts";
import { createWaveFieldSampler } from "@/domain";
import {
  computeProjectedShadowOffsetXZ,
  createOceanGeometry,
  detailQualityLevel,
} from "../ocean/OceanSurface";
import { WEATHER_PRESETS } from "../sky/atmosphere";
import {
  WAVE_COMPONENT_COUNT,
  createWaveUniforms,
  resolveEffectiveSeaState,
} from "../ocean/waveUniforms";

type WaveUniformsHandle = ReturnType<typeof createWaveUniforms>;

/** JS transcription of gerstnerSurface() in WAVE_GLSL, inside the unfaded region. */
function shaderGerstnerSurface(waves: WaveUniformsHandle, localX: number, localZ: number) {
  const { uWaves, uWaveGerstner } = waves.uniforms;
  let dx = 0;
  let dy = 0;
  let dz = 0;
  let jxx = 1;
  let jxz = 0;
  let jzz = 1;
  let gyx = 0;
  let gyz = 0;
  for (let i = 0; i < WAVE_COMPONENT_COUNT; i++) {
    const w = uWaves.value[i]!;
    const g = uWaveGerstner.value[i]!;
    const theta = w.w * (localX * w.y + localZ * w.z) + g.y;
    const sn = Math.sin(theta);
    const cs = Math.cos(theta);
    const bCos = g.x * cs;
    dx += bCos * w.y;
    dy += w.x * sn;
    dz += bCos * w.z;
    const kbSin = w.w * g.x * sn;
    jxx -= kbSin * w.y * w.y;
    jxz -= kbSin * w.y * w.z;
    jzz -= kbSin * w.z * w.z;
    const kaCos = w.w * w.x * cs;
    gyx += kaCos * w.y;
    gyz += kaCos * w.z;
  }
  // cross(tz, tx) where tx = (jxx, gyx, jxz), tz = (jxz, gyz, jzz)
  const nx = gyz * jxz - jzz * gyx;
  const ny = jzz * jxx - jxz * jxz;
  const nz = jxz * gyx - gyz * jxx;
  const invLen = 1 / Math.hypot(nx, ny, nz);
  const detJ = jxx * jzz - jxz * jxz;
  return {
    dispX: dx,
    dispY: dy,
    dispZ: dz,
    normalX: nx * invLen,
    normalY: ny * invLen,
    normalZ: nz * invLen,
    fold: Math.min(1, Math.max(0, 1 - detJ)),
  };
}

/** JS transcription of gerstnerDispXZ() in WAVE_GLSL, inside the unfaded region. */
function shaderDispXZ(waves: WaveUniformsHandle, p0x: number, p0z: number): [number, number] {
  const { uWaves, uWaveGerstner } = waves.uniforms;
  let dx = 0;
  let dz = 0;
  for (let i = 0; i < WAVE_COMPONENT_COUNT; i++) {
    const w = uWaves.value[i]!;
    const g = uWaveGerstner.value[i]!;
    const theta = w.w * (p0x * w.y + p0z * w.z) + g.y;
    const bCos = g.x * Math.cos(theta);
    dx += bCos * w.y;
    dz += bCos * w.z;
  }
  return [dx, dz];
}

/** JS transcription of 2-step fixed-point waveElevationAtWorld() in WAVE_GLSL. */
function shaderElevationAtWorld(waves: WaveUniformsHandle, x: number, z: number): number {
  const { uWaves, uWaveGerstner, uWaveCenter } = waves.uniforms;
  const localX = x - uWaveCenter.value.x;
  const localZ = z - uWaveCenter.value.y;
  const [d1x, d1z] = shaderDispXZ(waves, localX, localZ);
  let p0x = localX - d1x;
  let p0z = localZ - d1z;
  const [d2x, d2z] = shaderDispXZ(waves, p0x, p0z);
  p0x = localX - d2x;
  p0z = localZ - d2z;
  let elevation = 0;
  for (let i = 0; i < WAVE_COMPONENT_COUNT; i++) {
    const w = uWaves.value[i]!;
    const g = uWaveGerstner.value[i]!;
    elevation += w.x * Math.sin(w.w * (p0x * w.y + p0z * w.z) + g.y);
  }
  return elevation;
}

const STORM_SEA_STATE: SeaStateParams = {
  waveHeightM: SEA_STATE_PRESETS.storm.waveHeightM,
  wavePeriodSec: SEA_STATE_PRESETS.storm.wavePeriodSec,
  waveDirRad: 1.15,
};

/** Steepest uncoupled sea state reachable from the UI sliders (hits MAX_WAVE_STEEPNESS clamp). */
const STEEP_CHOP_SEA_STATE: SeaStateParams = {
  waveHeightM: 3.5,
  wavePeriodSec: 3.5,
  waveDirRad: 0.7,
};

describe("ocean uniforms", () => {
  it("populates 8 Gerstner components, tracks sea energy, and updates in place", () => {
    const waves = createWaveUniforms();
    expect(waves.uniforms.uWaves.value).toHaveLength(8);
    expect(waves.uniforms.uWaveGerstner.value).toHaveLength(8);

    const flat: SeaStateParams = { ...DEFAULT_SEA_STATE, waveHeightM: 0 };
    waves.update(0, 0, 0, flat);
    expect(waves.uniforms.uWaveTotalAmplitude.value).toBe(0);
    expect(waves.uniforms.uSeaEnergy.value).toBe(0);

    let prevEnergy = 0;
    for (const id of ["calm", "moderate", "fresh", "storm"] as const) {
      const preset = SEA_STATE_PRESETS[id];
      waves.update(0, 0, 1, {
        waveHeightM: preset.waveHeightM,
        wavePeriodSec: preset.wavePeriodSec,
        waveDirRad: 0.4,
      });
      expect(waves.uniforms.uSeaEnergy.value).toBeGreaterThan(prevEnergy);
      expect(waves.uniforms.uSeaEnergy.value).toBeLessThanOrEqual(1);
      prevEnergy = waves.uniforms.uSeaEnergy.value;
    }

    const waveRefs = [...waves.uniforms.uWaves.value];
    const gerstnerRefs = [...waves.uniforms.uWaveGerstner.value];
    waves.update(12.3, -45.6, 8.2, DEFAULT_SEA_STATE);
    waves.update(15.1, -40.2, 8.3, DEFAULT_SEA_STATE);
    for (let i = 0; i < 8; i++) {
      expect(waves.uniforms.uWaves.value[i]).toBe(waveRefs[i]);
      expect(waves.uniforms.uWaveGerstner.value[i]).toBe(gerstnerRefs[i]);
    }
  });

  it("matches CPU WaveFieldSampler for forward 8-component Gerstner displacement, normal, and fold", () => {
    const waves = createWaveUniforms();
    const sampler = createWaveFieldSampler();
    for (const seaState of [DEFAULT_SEA_STATE, STORM_SEA_STATE, STEEP_CHOP_SEA_STATE]) {
      for (const [x, z, t] of [
        [0, 0, 0],
        [37.3, -81.9, 12.4],
        [-4021.7, 9000.2, 3600],
        [1e5, 1e5, 60],
      ] as const) {
        waves.update(x, z, t, seaState);
        const centerX = waves.uniforms.uWaveCenter.value.x;
        const centerZ = waves.uniforms.uWaveCenter.value.y;
        for (const [localX, localZ] of [
          [0, 0],
          [23, -41],
          [-90, 77],
        ] as const) {
          const gpu = shaderGerstnerSurface(waves, localX, localZ);
          const worldX = centerX + localX + gpu.dispX;
          const worldZ = centerZ + localZ + gpu.dispZ;
          const cpu = sampler.sample(worldX, worldZ, t, seaState);
          expect(gpu.dispY).toBeCloseTo(cpu.elevationM, 6);
          expect(gpu.normalX).toBeCloseTo(cpu.normal.x, 6);
          expect(gpu.normalY).toBeCloseTo(cpu.normal.y, 6);
          expect(gpu.normalZ).toBeCloseTo(cpu.normal.z, 6);
          expect(gpu.fold).toBeCloseTo(cpu.crestFactor, 6);
        }
      }
    }
  });

  it("inverts Gerstner displacement accurately in 2 fixed-point steps at near and far coords", () => {
    const waves = createWaveUniforms();
    const sampler = createWaveFieldSampler();
    for (const [x, z, t] of [
      [0, 0, 0],
      [37.3, -81.9, 12.4],
      [-4021.7, 9000.2, 3600],
      [1e5, 1e5, 60],
    ] as const) {
      waves.update(x, z, t, DEFAULT_SEA_STATE);
      for (const [dx, dz] of [
        [0, 0],
        [23, -41],
        [-90, 77],
      ] as const) {
        const expected = sampler.sample(x + dx, z + dz, t, DEFAULT_SEA_STATE).elevationM;
        const inverted = shaderElevationAtWorld(waves, x + dx, z + dz);
        expect(Math.abs(inverted - expected)).toBeLessThan(0.01);
      }

      waves.update(x, z, t, STORM_SEA_STATE);
      for (const [dx, dz] of [
        [0, 0],
        [23, -41],
        [-90, 77],
      ] as const) {
        const expected = sampler.sample(x + dx, z + dz, t, STORM_SEA_STATE).elevationM;
        const inverted = shaderElevationAtWorld(waves, x + dx, z + dz);
        expect(Math.abs(inverted - expected)).toBeLessThan(0.045);
      }

      waves.update(x, z, t, STEEP_CHOP_SEA_STATE);
      for (const [dx, dz] of [
        [0, 0],
        [23, -41],
        [-90, 77],
      ] as const) {
        const expected = sampler.sample(x + dx, z + dz, t, STEEP_CHOP_SEA_STATE).elevationM;
        const inverted = shaderElevationAtWorld(waves, x + dx, z + dz);
        expect(Number.isFinite(inverted)).toBe(true);
        expect(Math.abs(inverted - expected)).toBeLessThan(0.08);
      }
    }
  });

  it("snaps the mesh centre to whole 2m grid cells", () => {
    const waves = createWaveUniforms();
    waves.update(10.9, -3.2, 0, DEFAULT_SEA_STATE);
    expect(waves.uniforms.uWaveCenter.value.toArray()).toEqual([10, -4]);
  });
});

describe("ocean multi-tier geometry", () => {
  it("builds a watertight, upward-facing multi-tier mesh with 0.5m core and 1300m horizon", () => {
    const geometry = createOceanGeometry();
    const pos = geometry.getAttribute("position");
    const index = geometry.getIndex()!;
    expect(pos.count).toBeGreaterThan(25_000);
    expect(pos.count).toBeLessThan(50_000);

    let maxCoord = 0;
    const coreCoords = new Set<string>();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      expect(y).toBe(0);
      maxCoord = Math.max(maxCoord, Math.abs(x), Math.abs(z));
      if (Math.abs(x) <= 28 && Math.abs(z) <= 28) coreCoords.add(`${x},${z}`);
    }
    expect(maxCoord).toBeCloseTo(1300, 6);
    // [-28, 28] at 0.5m spacing has 113 x 113 = 12,769 unique vertices.
    expect(coreCoords.size).toBe(113 * 113);

    // Every triangle must face strictly +Y, and every interior edge must have an exact opposite twin.
    const stride = pos.count;
    const directedEdges = new Set<number>();
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      const b = index.getX(i + 1);
      const c = index.getX(i + 2);
      const abx = pos.getX(b) - pos.getX(a);
      const abz = pos.getZ(b) - pos.getZ(a);
      const acx = pos.getX(c) - pos.getX(a);
      const acz = pos.getZ(c) - pos.getZ(a);
      const crossY = abz * acx - abx * acz;
      expect(crossY).toBeGreaterThan(0);

      for (const [u, v] of [
        [a, b],
        [b, c],
        [c, a],
      ] as const) {
        const edgeKey = u * stride + v;
        expect(directedEdges.has(edgeKey)).toBe(false);
        directedEdges.add(edgeKey);
      }
    }

    // Only edges lying on the ±1300m horizon boundary may lack an opposite half-edge.
    let boundaryEdges = 0;
    for (const edge of directedEdges) {
      const u = Math.floor(edge / stride);
      const v = edge - u * stride;
      if (!directedEdges.has(v * stride + u)) {
        const onHorizonU =
          Math.abs(Math.abs(pos.getX(u)) - 1300) < 1e-3 ||
          Math.abs(Math.abs(pos.getZ(u)) - 1300) < 1e-3;
        const onHorizonV =
          Math.abs(Math.abs(pos.getX(v)) - 1300) < 1e-3 ||
          Math.abs(Math.abs(pos.getZ(v)) - 1300) < 1e-3;
        expect(onHorizonU && onHorizonV).toBe(true);
        boundaryEdges++;
      }
    }
    expect(boundaryEdges).toBe(224);
    geometry.dispose();
  });
});

describe("resolveEffectiveSeaState", () => {
  const datasetSea: SeaStateParams = {
    waveHeightM: 2.8,
    wavePeriodSec: 7.4,
    waveDirRad: 1.9,
  };
  const simSea: SeaStateParams = {
    waveHeightM: 0.6,
    wavePeriodSec: 4.2,
    waveDirRad: 0.5,
  };

  function makeDataset(
    seaState?: SeaStateParams,
    source: TelemetryDataset["meta"]["source"] = "imported-csv",
  ): TelemetryDataset {
    return {
      meta: {
        id: "ds-1",
        name: "Test",
        source,
        durationSec: 10,
        frameCount: 0,
        originGeo: null,
        ...(seaState ? { seaState } : {}),
      },
      fieldProvenance: createDefaultFieldProvenance(),
      frames: [],
      ...(seaState ? { seaState } : {}),
    };
  }

  it("uses the active dataset seaState in replay mode when present", () => {
    const ds = makeDataset(datasetSea);
    expect(resolveEffectiveSeaState("replay", simSea, ds)).toBe(datasetSea);
  });

  it("uses DEFAULT_SEA_STATE for built-in tracks without explicit seaState even if sim seaState is storm", () => {
    const stormSea: SeaStateParams = {
      waveHeightM: SEA_STATE_PRESETS.storm.waveHeightM,
      wavePeriodSec: SEA_STATE_PRESETS.storm.wavePeriodSec,
      waveDirRad: 1.2,
    };
    const builtin = makeDataset(undefined, "builtin");
    expect(resolveEffectiveSeaState("replay", stormSea, builtin)).toBe(DEFAULT_SEA_STATE);
  });

  it("falls back to store seaState in replay mode when a non-builtin dataset has no seaState", () => {
    expect(resolveEffectiveSeaState("replay", simSea, makeDataset())).toBe(simSea);
    expect(resolveEffectiveSeaState("replay", simSea, null)).toBe(simSea);
  });

  it("always uses store seaState in simulation, training, and live modes", () => {
    const ds = makeDataset(datasetSea);
    expect(resolveEffectiveSeaState("simulation", simSea, ds)).toBe(simSea);
    expect(resolveEffectiveSeaState("training", simSea, ds)).toBe(simSea);
    expect(resolveEffectiveSeaState("live", simSea, ds)).toBe(simSea);
  });
});

describe("sun-projected ocean shadow & quality detail", () => {
  it("projects hull & rig shadow strictly opposite sun direction and shortens at high midday sun", () => {
    const midday = WEATHER_PRESETS.midday.sunDirection;
    const golden = WEATHER_PRESETS.golden.sunDirection;
    const dusk = WEATHER_PRESETS.dusk.sunDirection;

    const midShadow = computeProjectedShadowOffsetXZ(midday, 10);
    const goldShadow = computeProjectedShadowOffsetXZ(golden, 10);
    const duskShadow = computeProjectedShadowOffsetXZ(dusk, 10);

    // Opposite the horizontal sun ray (dot product strictly negative).
    expect(midShadow.dx * midday.x + midShadow.dz * midday.z).toBeLessThan(0);
    expect(goldShadow.dx * golden.x + goldShadow.dz * golden.z).toBeLessThan(0);
    expect(duskShadow.dx * dusk.x + duskShadow.dz * dusk.z).toBeLessThan(0);

    // Higher 58° midday sun casts a significantly shorter shadow than 20° golden hour.
    const midLen = Math.hypot(midShadow.dx, midShadow.dz);
    const goldLen = Math.hypot(goldShadow.dx, goldShadow.dz);
    const duskLen = Math.hypot(duskShadow.dx, duskShadow.dz);
    expect(midLen).toBeLessThan(goldLen * 0.4);
    // Low grazing twilight shadow remains clamped/bounded rather than stretching to infinity.
    expect(duskLen).toBeLessThanOrEqual(36.01);
  });

  it("maps graphics quality presets to ocean fragment detail tiers", () => {
    expect(detailQualityLevel("low")).toBe(0);
    expect(detailQualityLevel("medium")).toBe(1);
    expect(detailQualityLevel("high")).toBe(2);
  });
});
