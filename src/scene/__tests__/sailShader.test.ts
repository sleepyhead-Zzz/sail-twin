import { describe, expect, it } from "vitest";
import { Vector3 } from "three";
import { DEG_TO_RAD, createNeutralTelemetryFrame } from "@/contracts";
import { VESSEL_PROFILE_IDS, createWindModel } from "@/domain";
import { computeEnsignTargetYawRad, computeWindexTargetYawRad } from "../boat/VesselDetails";
import { getVesselLivery } from "../boat/glbMaterials";
import {
  createCompassCardTexture,
  createSailInsigniaTexture,
  getVesselSailNumber,
} from "../boat/sailCanvasTextures";
import { PROCEDURAL_RIG, createGlbRig, createSailGeometry } from "../boat/sailGeometry";
import {
  LUFF_ONSET_RAD,
  SAIL_FRAGMENT_GLSL,
  SAIL_SHAPE_GLSL,
  VESSEL_SAIL_STYLES,
  applyVesselSailStyle,
  assembleSailUniforms,
  computeSailVisualState,
  createIndependentRigSailMotion,
  createSailUniforms,
  getReefHoistScale,
  getVesselSailStyle,
  updateRigSailUniforms,
} from "../boat/sailShader";

const SETTLED = Number.POSITIVE_INFINITY;

function frameAt(awaDeg: number, speedMps = 8) {
  return createNeutralTelemetryFrame({
    apparentWindAngleRad: awaDeg * DEG_TO_RAD,
    apparentWindSpeedMps: speedMps,
  });
}

function settledCamber(awaDeg: number, speedMps?: number): number {
  return computeSailVisualState(frameAt(awaDeg, speedMps), 0, SETTLED).camberSigned;
}

function luffAt(awaDeg: number): number {
  return computeSailVisualState(frameAt(awaDeg), 0, SETTLED).luffIntensity;
}

describe("sail camber", () => {
  it("grows with apparent wind speed and angle, and stays within [-1, 1]", () => {
    for (const awaDeg of [20, 60, 120, 180]) {
      let previous = 0;
      for (let speedMps = 1; speedMps <= 24; speedMps++) {
        const camber = Math.abs(settledCamber(awaDeg, speedMps));
        expect(camber).toBeGreaterThan(previous);
        expect(camber).toBeLessThanOrEqual(1);
        previous = camber;
      }
    }
    let previous = 0;
    for (let awaDeg = 5; awaDeg <= 180; awaDeg += 5) {
      const camber = Math.abs(settledCamber(awaDeg));
      expect(camber).toBeGreaterThan(previous);
      previous = camber;
    }
    expect(settledCamber(90, 0)).toBeCloseTo(0, 12);
  });

  it("fills to leeward, the side auto trim eases the boom to", () => {
    const wind = createWindModel();
    for (const awaDeg of [15, 45, 90, 170]) {
      expect(settledCamber(awaDeg)).toBeLessThan(0);
      expect(settledCamber(-awaDeg)).toBeCloseTo(-settledCamber(awaDeg), 12);
      const { mainSailAngleRad } = wind.computeAutoSailTrim(awaDeg * DEG_TO_RAD);
      expect(Math.sign(settledCamber(awaDeg))).toBe(Math.sign(mainSailAngleRad));
    }
  });

  it("eases through a tack without snapping, then settles on the new side", () => {
    const starboard = settledCamber(40);
    let camber = starboard;
    for (let i = 0; i < 180; i++) {
      const next = computeSailVisualState(frameAt(-40), camber, 1 / 60).camberSigned;
      expect(next).toBeGreaterThan(camber);
      expect(next - camber).toBeLessThan(0.08);
      camber = next;
    }
    expect(camber).toBeCloseTo(-starboard, 2);
  });

  it("holds while paused and jumps straight to the target on a seek", () => {
    expect(computeSailVisualState(frameAt(-60), 0.2, 0).camberSigned).toBe(0.2);
    const target = settledCamber(-60);
    expect(target).not.toBeCloseTo(0.2, 1);
    for (const dtSec of [-3, 5]) {
      expect(computeSailVisualState(frameAt(-60), 0.2, dtSec).camberSigned).toBeCloseTo(target, 12);
    }
  });

  it("still eases over the longest step of a 4x replay", () => {
    const target = settledCamber(-60);
    const { camberSigned } = computeSailVisualState(frameAt(-60), -target, 0.4);
    expect(camberSigned).toBeGreaterThan(-target);
    expect(camberSigned).toBeLessThan(0.9 * target);
  });

  it("reuses the caller's state object", () => {
    const out = { camberSigned: 0, luffIntensity: 0 };
    expect(computeSailVisualState(frameAt(30), 0, SETTLED, out)).toBe(out);
  });
});

describe("luffing", () => {
  it("starts inside the no-go zone and is off outside it", () => {
    expect(LUFF_ONSET_RAD).toBeCloseTo(36 * DEG_TO_RAD, 12);
    expect(luffAt(0)).toBe(1);
    for (const awaDeg of [10, 25, 35]) {
      expect(luffAt(awaDeg)).toBeGreaterThan(0);
      expect(luffAt(-awaDeg)).toBe(luffAt(awaDeg));
    }
    for (const awaDeg of [36.001, 60, 180]) expect(luffAt(awaDeg)).toBe(0);
  });

  it("falls continuously from head to wind to the edge of the zone", () => {
    const stepDeg = 0.05;
    let previous = luffAt(0);
    for (let awaDeg = stepDeg; awaDeg <= 45; awaDeg += stepDeg) {
      const luff = luffAt(awaDeg);
      expect(luff).toBeLessThanOrEqual(previous);
      expect(previous - luff).toBeLessThan(0.005);
      previous = luff;
    }
  });
});

describe("sail uniforms", () => {
  it("stay finite and bounded for every extreme but finite input", () => {
    const uniforms = createSailUniforms();
    for (const awaDeg of [-180, -36, 0, 36, 180]) {
      for (const speedMps of [0, 1e-9, 60, Number.MAX_VALUE]) {
        for (const timeSec of [0, 60, 1e9]) {
          for (const dtSec of [Number.NEGATIVE_INFINITY, -1, 0, 1 / 60, SETTLED]) {
            const state = computeSailVisualState(frameAt(awaDeg, speedMps), 0.5, dtSec);
            assembleSailUniforms(state, timeSec, uniforms);
            const { uCamber, uLuff, uLuffPhase } = uniforms;
            for (const { value } of [uCamber, uLuff, uLuffPhase]) {
              expect(Number.isFinite(value)).toBe(true);
            }
            expect(Math.abs(uCamber.value)).toBeLessThanOrEqual(1);
            expect(uLuffPhase.value).toBeLessThan(2 * Math.PI);
          }
        }
      }
    }
  });

  it("refuses a non-finite value before it reaches the GPU", () => {
    const uniforms = createSailUniforms();
    const good = { camberSigned: 0.5, luffIntensity: 0.25 };
    assembleSailUniforms(good, 1, uniforms);
    for (const [state, timeSec] of [
      [{ ...good, camberSigned: Number.NaN }, 1],
      [{ ...good, luffIntensity: Number.POSITIVE_INFINITY }, 1],
      [good, Number.NaN],
    ] as const) {
      expect(() => assembleSailUniforms(state, timeSec, uniforms)).toThrow(RangeError);
    }
    expect(uniforms.uCamber.value).toBe(0.5);
  });
});

/** Runs the real sailOffset() source, which uses only scalar maths that JavaScript shares. */
function compileSailOffset() {
  const body = /float sailOffset\(vec2 s\) \{([\s\S]*?)\n\}/.exec(SAIL_SHAPE_GLSL)![1]!;
  const run = new Function(
    ...["s", "uCamber", "uLuff", "uLuffPhase", "uChord", "sin", "mix", "smoothstep"],
    body.replaceAll(/\bfloat (\w+) =/g, "const $1 ="),
  );
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  const smoothstep = (lo: number, hi: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
    return t * t * (3 - 2 * t);
  };
  return (u: number, v: number, camber: number, luff: number, phase = 0.7): number =>
    run({ x: u, y: v }, camber, luff, phase, { x: 4.7, y: 0.2 }, Math.sin, mix, smoothstep);
}

describe("sail shape", () => {
  const offset = compileSailOffset();

  it("never leaves the luff, foot or head, however full or flogging", () => {
    for (const [camber, luff] of [
      [1, 0],
      [-1, 0],
      [0.4, 1],
      [-0.4, 0.5],
    ] as const) {
      for (let i = 0; i <= 20; i++) {
        expect(offset(0, i / 20, camber, luff)).toBeCloseTo(0, 12);
        expect(offset(i / 20, 0, camber, luff)).toBeCloseTo(0, 12);
        expect(offset(i / 20, 1, camber, luff)).toBeCloseTo(0, 12);
      }
    }
  });

  it("bellies towards the sign of the camber and flogs hardest at the leech", () => {
    expect(offset(0.45, 0.4, 1, 0)).toBeGreaterThan(0.3);
    expect(offset(0.45, 0.4, -1, 0)).toBeCloseTo(-offset(0.45, 0.4, 1, 0), 12);
    const travel = (u: number) => Math.abs(offset(u, 0.5, 0, 1, 0) - offset(u, 0.5, 0, 1, Math.PI));
    expect(travel(1)).toBeGreaterThan(0.05);
    expect(travel(0.1)).toBeLessThan(travel(1) / 5);
  });
});

describe("rig layout", () => {
  const glb = createGlbRig({
    rudderPivot: [0, -0.2, 5],
    mastGroup: [0, 1.24, -0.75],
    boomPivot: [0, 1.03, 0.13],
    forestayPivot: [0, 0.03, -4.57],
  });

  it("cuts the .glb sails to the measured mast, boom and forestay", () => {
    const { mastGroup, boomPivot, forestayPivot, forestayAxis, mainSail, jibSail } = glb;
    const boomY = mastGroup[1] + boomPivot[1];
    expect(mainSail.head[1] - mainSail.tack[1]).toBeCloseTo(11.75, 6);
    expect(boomY + mainSail.head[1]).toBeLessThan(14.341);
    expect(mainSail.clew[2]).toBeLessThan(4.943);
    // Run the stay up from its pivot: it must meet the mast at the measured 13.791 m.
    const hoist = (13.791 - mastGroup[1] - forestayPivot[1]) / forestayAxis.y;
    expect(mastGroup[2] + forestayPivot[2] + forestayAxis.z * hoist).toBeCloseTo(-0.66, 2);
    for (const corner of [jibSail.tack, jibSail.head]) {
      expect(new Vector3(...corner).cross(forestayAxis).length()).toBeCloseTo(0, 6);
    }
    // Sheeted amidships, the jib clears the front of the mast.
    expect(mastGroup[2] + forestayPivot[2] + jibSail.clew[2]).toBeLessThan(mastGroup[2] - 0.2);
  });

  it("gives every sail a 24 by 32 grid with tangents that match its surface", () => {
    for (const plan of [glb.mainSail, glb.jibSail, PROCEDURAL_RIG.mainSail]) {
      const geometry = createSailGeometry(plan);
      const position = geometry.getAttribute("position");
      const tangents = geometry.getAttribute("aTangents");
      expect(position.count).toBe(25 * 33);
      expect(geometry.getIndex()!.count).toBe(24 * 32 * 6);
      const row = 25;
      for (let i = row; i < position.count - row; i++) {
        const acrossSpan = (position.getZ(i + row) - position.getZ(i - row)) * 16;
        expect(tangents.getW(i)).toBeCloseTo(acrossSpan, 1);
        if (i % row === 0 || i % row === row - 1) continue;
        const acrossChord = (position.getZ(i + 1) - position.getZ(i - 1)) * 12;
        expect(tangents.getY(i)).toBeCloseTo(acrossChord, 4);
      }
    }
  });
});

describe("independent main/jib trim, reefing, and vessel liveries", () => {
  it("changes main uCamber and uLuff when manually trimming main 10° -> 70° without affecting jib uniforms", () => {
    const mainUniformsTight = createSailUniforms();
    const jibUniformsTight = createSailUniforms();
    const motionTight = createIndependentRigSailMotion();

    // Starboard beam reach (AWA = +70°, AWS = 9 m/s), jib fixed at -25°, main tight (-10°).
    const tightFrame = createNeutralTelemetryFrame({
      timestampSec: 5,
      apparentWindAngleRad: 70 * DEG_TO_RAD,
      apparentWindSpeedMps: 9,
      mainSailAngleRad: -10 * DEG_TO_RAD,
      jibSailAngleRad: -25 * DEG_TO_RAD,
    });
    updateRigSailUniforms(
      tightFrame,
      0.56,
      motionTight,
      mainUniformsTight,
      jibUniformsTight,
      SETTLED,
    );

    const mainUniformsLoose = createSailUniforms();
    const jibUniformsLoose = createSailUniforms();
    const motionLoose = createIndependentRigSailMotion();

    // Same AWA & jib (-25°), but main eased all the way out to -70° (aligned with AWA -> luffing!).
    const looseFrame = createNeutralTelemetryFrame({
      timestampSec: 5,
      apparentWindAngleRad: 70 * DEG_TO_RAD,
      apparentWindSpeedMps: 9,
      mainSailAngleRad: -70 * DEG_TO_RAD,
      jibSailAngleRad: -25 * DEG_TO_RAD,
    });
    updateRigSailUniforms(
      looseFrame,
      0.56,
      motionLoose,
      mainUniformsLoose,
      jibUniformsLoose,
      SETTLED,
    );

    // Counterexample guard (§6.2): manual main trim MUST materially change main uCamber & uLuff.
    expect(mainUniformsTight.uCamber.value).not.toBeCloseTo(mainUniformsLoose.uCamber.value, 2);
    expect(Math.abs(mainUniformsTight.uCamber.value)).toBeGreaterThan(
      Math.abs(mainUniformsLoose.uCamber.value) + 0.3,
    );
    expect(mainUniformsLoose.uLuff.value).toBeGreaterThan(mainUniformsTight.uLuff.value + 0.4);

    // Jib uniforms must remain strictly independent of main trim changes.
    expect(jibUniformsLoose.uCamber.value).toBeCloseTo(jibUniformsTight.uCamber.value, 10);
    expect(jibUniformsLoose.uLuff.value).toBeCloseTo(jibUniformsTight.uLuff.value, 10);
  });

  it("changes jib uniforms independently of main trim", () => {
    const mainA = createSailUniforms();
    const jibA = createSailUniforms();
    const mainB = createSailUniforms();
    const jibB = createSailUniforms();

    const base = {
      timestampSec: 12,
      apparentWindAngleRad: 65 * DEG_TO_RAD,
      apparentWindSpeedMps: 8,
      mainSailAngleRad: -20 * DEG_TO_RAD,
    };
    updateRigSailUniforms(
      createNeutralTelemetryFrame({ ...base, jibSailAngleRad: -15 * DEG_TO_RAD }),
      0.56,
      createIndependentRigSailMotion(),
      mainA,
      jibA,
      SETTLED,
    );
    updateRigSailUniforms(
      createNeutralTelemetryFrame({ ...base, jibSailAngleRad: -65 * DEG_TO_RAD }),
      0.56,
      createIndependentRigSailMotion(),
      mainB,
      jibB,
      SETTLED,
    );

    expect(jibA.uCamber.value).not.toBeCloseTo(jibB.uCamber.value, 2);
    expect(jibB.uLuff.value).toBeGreaterThan(jibA.uLuff.value + 0.4);
    expect(mainA.uCamber.value).toBeCloseTo(mainB.uCamber.value, 10);
    expect(mainA.uLuff.value).toBeCloseTo(mainB.uLuff.value, 10);
  });

  it("reduces mainsail hoist cleanly across reef levels and gives each vessel class a distinct livery", () => {
    expect(getReefHoistScale(0)).toBe(1);
    expect(getReefHoistScale(1)).toBeLessThan(getReefHoistScale(0));
    expect(getReefHoistScale(2)).toBeLessThan(getReefHoistScale(1));
    expect(getReefHoistScale(2)).toBeGreaterThan(0.4);

    const trainer = getVesselLivery("trainer-7m");
    const racer = getVesselLivery("racer-11m");
    const cruiser = getVesselLivery("cruiser-13m");
    expect(
      new Set([
        trainer.proceduralBootstripe,
        racer.proceduralBootstripe,
        cruiser.proceduralBootstripe,
      ]).size,
    ).toBe(3);
    expect(new Set([trainer.gelcoatTint, racer.gelcoatTint, cruiser.gelcoatTint]).size).toBe(3);
  });

  it("assigns distinct photorealistic sail styles, existing textures, draft stripes, and sail numbers to every vessel class", () => {
    const textureFilesOnDisk = Object.keys(import.meta.glob("/public/textures/*"));
    const stripeColors = new Set<string>();
    const sailNumbers = new Set<string>();

    for (const id of VESSEL_PROFILE_IDS) {
      const style = getVesselSailStyle(id);
      expect(VESSEL_SAIL_STYLES[id]).toBe(style);
      expect(textureFilesOnDisk).toContain(`/public${style.textureUrl}`);
      expect(style.weaveScaleM).toBeGreaterThan(0);
      expect(style.translucency).toBeGreaterThan(0);
      expect(style.translucency).toBeLessThanOrEqual(1.2);
      stripeColors.add(style.draftStripeColor);

      const num = getVesselSailNumber(id);
      expect(num.length).toBeGreaterThan(0);
      sailNumbers.add(num);

      const mainUniforms = createSailUniforms();
      const jibUniforms = createSailUniforms();
      applyVesselSailStyle(id, true, mainUniforms);
      applyVesselSailStyle(id, false, jibUniforms);
      expect(mainUniforms.uHasInsignia.value).toBe(1);
      expect(jibUniforms.uHasInsignia.value).toBe(0);
      expect(Number.isFinite(mainUniforms.uWeaveScale.value)).toBe(true);
      expect(Number.isFinite(mainUniforms.uTranslucency.value)).toBe(true);

      const insignia = createSailInsigniaTexture(id);
      expect(insignia).toBeDefined();
      insignia.dispose();
    }

    expect(VESSEL_SAIL_STYLES["racer-11m"].textureUrl).toBe("/textures/sail_carbon.webp");
    expect(VESSEL_SAIL_STYLES["trainer-7m"].headAccentMix).toBeGreaterThan(0.5);
    expect(stripeColors.size).toBe(VESSEL_PROFILE_IDS.length);
    expect(sailNumbers).toEqual(new Set(["07", "11", "13"]));

    // Shader includes horizontal Draft Stripes and projects sail numbers left-to-right on BOTH sides.
    expect(SAIL_FRAGMENT_GLSL).toContain("draftBand(vUv.y, 0.28");
    const readUMatch = /float readU = gl_FrontFacing \? ([^:]+) : ([^;]+);/.exec(
      SAIL_FRAGMENT_GLSL,
    );
    expect(readUMatch).not.toBeNull();
    const evalReadU = (frontFacing: boolean, localU: number): number => {
      const expr = (frontFacing ? readUMatch![1]! : readUMatch![2]!).trim();
      return expr.includes("1.0 - localUv.x") ? 1 - localU : localU;
    };
    // Verify against real createSailGeometry winding: front normal points +X (starboard).
    const sampleGeom = createSailGeometry(PROCEDURAL_RIG.mainSail);
    const pos = sampleGeom.getAttribute("position");
    const idx = sampleGeom.getIndex()!;
    const a = new Vector3().fromBufferAttribute(pos, idx.getX(0));
    const b = new Vector3().fromBufferAttribute(pos, idx.getX(1));
    const c = new Vector3().fromBufferAttribute(pos, idx.getX(2));
    const frontNormal = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a));
    expect(frontNormal.x).toBeGreaterThan(0);
    // From starboard (+X looking -X, up=+Y): screenRight = (-1,0,0)x(0,1,0) = (0,0,-1), so localU decreases along screenRight -> readU must invert on front face.
    // From port (-X looking +X, up=+Y): screenRight = (1,0,0)x(0,1,0) = (0,0,+1), so localU increases along screenRight -> readU must stay direct on back face.
    expect(evalReadU(true, 0.8) - evalReadU(true, 0.2)).toBeLessThan(0);
    expect(evalReadU(false, 0.8) - evalReadU(false, 0.2)).toBeGreaterThan(0);
    sampleGeom.dispose();

    const compassTex = createCompassCardTexture();
    expect(compassTex).toBeDefined();
    compassTex.dispose();
  });

  it("keeps masthead Windex and stern ensign yaw finite and sign-consistent with AWA", () => {
    // Wind from starboard (+90 deg) -> vane points into starboard (+X -> yaw -90 deg), ensign flies to port (-X -> yaw -90 deg).
    expect(computeWindexTargetYawRad(Math.PI / 2)).toBeCloseTo(-Math.PI / 2, 10);
    expect(computeWindexTargetYawRad(-Math.PI / 4)).toBeCloseTo(Math.PI / 4, 10);
    expect(computeEnsignTargetYawRad(Math.PI / 3)).toBeCloseTo(-Math.PI / 3, 10);
    expect(computeWindexTargetYawRad(Number.NaN)).toBe(0);
    expect(computeEnsignTargetYawRad(Number.POSITIVE_INFINITY)).toBe(0);
  });
});
