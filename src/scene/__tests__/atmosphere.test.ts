import { describe, expect, it } from "vitest";
import { Euler, Vector3 } from "three";
import { DEG_TO_RAD, RAD_TO_DEG, type WeatherPresetId } from "@/contracts";
import { headingToForwardXZ } from "@/domain";
import { getGraphicsQualityProfile } from "../SceneRoot";
import { rainCountForQuality } from "../effects/WeatherRain";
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

describe("golden-hour sky", () => {
  it("keeps the sun low, and turns the HDRI glow to the same bearing", () => {
    const elevationDeg = Math.asin(SUN_DIRECTION.y) * RAD_TO_DEG;
    expect(elevationDeg).toBeGreaterThanOrEqual(18);
    expect(elevationDeg).toBeLessThanOrEqual(22);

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
  const allPresets: readonly WeatherPresetId[] = ["midday", "golden", "squall", "dusk"];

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
    expect(med.composerMultisampling).toBe(0);
    expect(high.dpr).toEqual([1, 2]);
    expect(high.enableBloom).toBe(true);
    expect(high.composerMultisampling).toBe(4);

    expect(shadowMapSizeForQuality("low")).toBe(512);
    expect(shadowMapSizeForQuality("medium")).toBe(1024);
    expect(shadowMapSizeForQuality("high")).toBe(2048);

    expect(rainCountForQuality("low")).toBeLessThan(rainCountForQuality("medium"));
    expect(rainCountForQuality("medium")).toBeLessThan(rainCountForQuality("high"));
  });
});
