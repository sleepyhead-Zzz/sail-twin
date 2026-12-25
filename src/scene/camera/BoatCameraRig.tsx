import { useRef, type ComponentRef } from "react";
import { OrbitControls } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { MathUtils, Spherical, Vector3 } from "three";
import { DEG_TO_RAD, type CameraPreset, type VesselProfileId } from "@/contracts";
import {
  createWaveFieldSampler,
  getVesselProfile,
  normalizeAnglePi,
  shortestAngleDelta,
  type WaveSlopeTarget,
} from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { getVesselVisual } from "../boat/vesselVisuals";
import { resolveEffectiveSeaState } from "../ocean/waveUniforms";

interface PresetView {
  /** Look-at point in the boat's level heading frame (+X starboard, -Z forward). */
  readonly focus: Vector3;
  /** Camera position relative to the focus, in the same frame. */
  readonly offset: Vector3;
}

export interface CinematicShot extends PresetView {
  readonly id: "bow-quarter" | "stern-chase" | "drone-overview" | "cockpit-trim";
  /** Gentle broadcast orbit sweep rate in rad/s during the shot. */
  readonly driftRateRadPerSec: number;
}

export const CINEMATIC_SHOT_DURATION_SEC = 9;

export const CINEMATIC_SHOTS: readonly CinematicShot[] = [
  // 1. Low water-skimming bow quarter: dramatic America's Cup hero angle looking aft across bow & sails.
  {
    id: "bow-quarter",
    focus: new Vector3(0, 4.4, -0.5),
    offset: new Vector3(12.5, 2.2, -16.5),
    driftRateRadPerSec: 0.035,
  },
  // 2. Quartering stern chase: sleek trailing broadcast angle highlighting wake, trim & heel.
  {
    id: "stern-chase",
    focus: new Vector3(0, 4.0, -1.0),
    offset: new Vector3(-11.5, 3.6, 18.5),
    driftRateRadPerSec: -0.028,
  },
  // 3. High drone panoramic overview: sweeping tactical view of ocean, bow arc & track.
  {
    id: "drone-overview",
    focus: new Vector3(0, 2.0, 0),
    offset: new Vector3(24, 28, 30),
    driftRateRadPerSec: 0.04,
  },
  // 4. Intimate starboard cockpit trim: close-in detail of mainsail, jib & helm.
  {
    id: "cockpit-trim",
    focus: new Vector3(0, 3.4, 1.0),
    offset: new Vector3(6.8, 2.3, 7.6),
    driftRateRadPerSec: -0.022,
  },
];

type ExteriorPreset = Exclude<CameraPreset, "cockpit" | "cinematic">;

/** Framed on the 11 m boat; other classes scale the distance so each one fills the shot alike. */
const EXTERIOR_VIEWS: Readonly<Record<ExteriorPreset, PresetView>> = {
  // Balanced hero framing: lifts the hull, waterline reflection, and V-wake cleanly above the bottom dock.
  chase: { focus: new Vector3(0.6, 5.1, 0), offset: new Vector3(13.2, 2.9, 24) },
  stern: { focus: new Vector3(0, 2.7, -1), offset: new Vector3(1.3, 1.7, 11.5) },
  overview: { focus: new Vector3(0, 2, 0), offset: new Vector3(26, 36, 38) },
};

/** Windward helm: 1 sits to starboard, -1 to port. */
export type HelmSide = 1 | -1;
const BOOM_SIDE_THRESHOLD_RAD = 0.06;

/** The helm sits to windward, opposite the boom, and stays put while the boom crosses. */
export function resolveHelmSide(mainSailAngleRad: number, current: HelmSide): HelmSide {
  if (Math.abs(mainSailAngleRad) < BOOM_SIDE_THRESHOLD_RAD) return current;
  return mainSailAngleRad > 0 ? -1 : 1;
}

interface VesselViews {
  readonly exterior: Readonly<Record<ExteriorPreset, PresetView>>;
  readonly cinematic: readonly PresetView[];
  readonly starboardHelm: PresetView;
  readonly portHelm: PresetView;
}

function scaledView({ focus, offset }: PresetView, scale: number): PresetView {
  return {
    focus: focus.clone().multiplyScalar(scale),
    offset: offset.clone().multiplyScalar(scale),
  };
}

function helmView(id: VesselProfileId, side: HelmSide): PresetView {
  const { cockpitEye, cockpitFocus } = getVesselVisual(id);
  const focus = new Vector3(side * cockpitFocus[0], cockpitFocus[1], cockpitFocus[2]);
  const eye = new Vector3(side * cockpitEye[0], cockpitEye[1], cockpitEye[2]);
  return { focus, offset: eye.sub(focus) };
}

function createVesselViews(id: VesselProfileId): VesselViews {
  const scale = 0.35 + 0.65 * getVesselProfile(id).visualScale;
  return {
    exterior: {
      chase: scaledView(EXTERIOR_VIEWS.chase, scale),
      stern: scaledView(EXTERIOR_VIEWS.stern, scale),
      overview: EXTERIOR_VIEWS.overview,
    },
    cinematic: CINEMATIC_SHOTS.map((shot) => scaledView(shot, scale)),
    starboardHelm: helmView(id, 1),
    portHelm: helmView(id, -1),
  };
}

const VESSEL_VIEWS: Readonly<Record<VesselProfileId, VesselViews>> = {
  "trainer-7m": createVesselViews("trainer-7m"),
  "racer-11m": createVesselViews("racer-11m"),
  "cruiser-13m": createVesselViews("cruiser-13m"),
};

/** Picks one of the prebuilt views, so its identity tells the rig when to start a new move. */
export function resolvePresetView(
  preset: CameraPreset,
  vesselId: VesselProfileId,
  shotIndex: number,
  helmSide: HelmSide,
): PresetView {
  const views = VESSEL_VIEWS[vesselId];
  if (preset === "cockpit") return helmSide > 0 ? views.starboardHelm : views.portHelm;
  if (preset === "cinematic") return views.cinematic[shotIndex]!;
  return views.exterior[preset];
}

export interface CinematicDirectorState {
  shotIndex: number;
  shotElapsedSec: number;
  userYielded: boolean;
}

export function createCinematicDirectorState(): CinematicDirectorState {
  return {
    shotIndex: 0,
    shotElapsedSec: 0,
    userYielded: false,
  };
}

export function resetCinematicDirector(state: CinematicDirectorState): void {
  state.shotIndex = 0;
  state.shotElapsedSec = 0;
  state.userYielded = false;
}

/** Immediately yields cinematic auto-director control on any user orbit drag/wheel. */
export function yieldCinematicDirector(state: CinematicDirectorState): void {
  state.userYielded = true;
}

/**
 * Advances the cinematic auto-director clock in-place (zero allocations).
 * Returns true when transitioning to the next curated broadcast angle.
 */
export function stepCinematicDirector(state: CinematicDirectorState, deltaSec: number): boolean {
  if (state.userYielded) return false;
  const dt = Number.isFinite(deltaSec) && deltaSec > 0 ? Math.min(deltaSec, 0.25) : 0;
  if (dt === 0) return false;
  state.shotElapsedSec += dt;
  if (state.shotElapsedSec >= CINEMATIC_SHOT_DURATION_SEC) {
    const steps = Math.floor(state.shotElapsedSec / CINEMATIC_SHOT_DURATION_SEC);
    state.shotElapsedSec -= steps * CINEMATIC_SHOT_DURATION_SEC;
    state.shotIndex = (state.shotIndex + steps) % CINEMATIC_SHOTS.length;
    return true;
  }
  return false;
}

const UP = new Vector3(0, 1, 0);
const SEEK_JUMP_M = 20;
const MIN_POLAR_ANGLE = 0.15;
const MAX_POLAR_ANGLE = 1.68;
const TRACK_RATE = 7;
/** Slower than the swell, so exterior cameras do not bob with every wave. */
const HEAVE_RATE = 1;
const HEADING_RATE = 1.6;
const COCKPIT_TRACK_RATE = 14;
const COCKPIT_HEAVE_RATE = 10;
const COCKPIT_HEADING_RATE = 8;
const PRESET_RATE = 3.2;
const CINEMATIC_TRANSITION_RATE = 1.45;
const ROLL_RATE = 6;

export const CAMERA_WAVE_CLEARANCE_M = 0.65;
export const COCKPIT_WAVE_CLEARANCE_M = 0.45;
export const COCKPIT_ROLL_FOLLOW_RATIO = 0.35;
export const COCKPIT_MAX_ROLL_RAD = 18 * DEG_TO_RAD;

/** Keeps every camera view strictly above the live wave surface plus clearance. */
export function clampCameraAboveWave(
  cameraY: number,
  waveElevationM: number,
  clearanceM: number,
): number {
  return Math.max(cameraY, waveElevationM + clearanceM);
}

/** Damped roll fraction for cockpit view, capped to prevent motion sickness. */
export function computeCockpitRollRad(rollRad: number): number {
  const scaled = rollRad * COCKPIT_ROLL_FOLLOW_RATIO;
  return Math.max(-COCKPIT_MAX_ROLL_RAD, Math.min(COCKPIT_MAX_ROLL_RAD, scaled));
}

function createRigState() {
  const waveTarget: WaveSlopeTarget = { elevationM: 0, slopeX: 0, slopeZ: 0 };
  return {
    preset: null as CameraPreset | null,
    view: null as PresetView | null,
    vesselId: null as VesselProfileId | null,
    helmSide: 1 as HelmSide,
    /** The user has turned the view, so a tack must not swing it back. */
    orbited: false,
    transitioning: false,
    cinematic: createCinematicDirectorState(),
    boat: new Vector3(),
    focus: new Vector3(),
    yaw: 0,
    roll: 0,
    lastClampLiftY: 0,
    offset: new Vector3(),
    scratch: new Vector3(),
    viewDir: new Vector3(),
    current: new Spherical(),
    goal: new Spherical(),
    waves: createWaveFieldSampler(),
    waveTarget,
  };
}

export function BoatCameraRig() {
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  const rigRef = useRef<ReturnType<typeof createRigState> | null>(null);

  // Runs after OrbitControls (-1), adding boat motion on top of the user's orbit.
  useFrame(({ camera }, delta) => {
    const controls = controlsRef.current;
    if (!controls) return;
    const rig = (rigRef.current ??= createRigState());
    const { timestampSec, x, y, z, headingRad, rollRad, mainSailAngleRad } =
      telemetryChannel.getLiveFrame();
    const { cameraPreset, vesselProfileId, mode, seaState, activeDataset } = useAppStore.getState();
    const effectiveSeaState = resolveEffectiveSeaState(mode, seaState, activeDataset);
    const isCockpit = cameraPreset === "cockpit";
    const isCinematic = cameraPreset === "cinematic";
    const { boat, focus, offset, scratch, viewDir, current, goal, waves, waveTarget, cinematic } =
      rig;

    if (rig.preset !== cameraPreset || rig.vesselId !== vesselProfileId) {
      if (isCinematic) resetCinematicDirector(cinematic);
      rig.orbited = false;
      rig.vesselId = vesselProfileId;
    }
    if (isCinematic) stepCinematicDirector(cinematic, delta);
    if (!rig.orbited) rig.helmSide = resolveHelmSide(mainSailAngleRad, rig.helmSide);

    const activeCinematicShot = CINEMATIC_SHOTS[cinematic.shotIndex]!;
    const view = resolvePresetView(
      cameraPreset,
      vesselProfileId,
      cinematic.shotIndex,
      rig.helmSide,
    );
    if (rig.view !== view) {
      rig.transitioning = rig.view !== null;
      rig.view = view;
    }

    if (rig.preset === null) {
      boat.set(x, isCockpit ? y : 0, z);
      rig.yaw = -headingRad;
      rig.roll = isCockpit ? computeCockpitRollRad(rollRad) : 0;
      rig.lastClampLiftY = 0;
      focus.copy(view.focus);
      offset.copy(view.offset).applyAxisAngle(UP, rig.yaw);
    } else {
      offset.copy(camera.position).sub(controls.target);
      if (rig.lastClampLiftY > 0) {
        offset.y -= rig.lastClampLiftY;
        // Restore user orbit inside polar limits so wave crests never ratchet the camera upward.
        current.setFromVector3(offset);
        current.phi = MathUtils.clamp(current.phi, MIN_POLAR_ANGLE, MAX_POLAR_ANGLE);
        offset.setFromSpherical(current);
      }
    }
    rig.preset = cameraPreset;

    const trackRate = isCockpit ? COCKPIT_TRACK_RATE : TRACK_RATE;
    const heaveRate = isCockpit ? COCKPIT_HEAVE_RATE : HEAVE_RATE;
    const headingRate = isCockpit ? COCKPIT_HEADING_RATE : HEADING_RATE;

    if (Math.hypot(x - boat.x, z - boat.z) > SEEK_JUMP_M) boat.set(x, y, z);
    boat.x = MathUtils.damp(boat.x, x, trackRate, delta);
    boat.y = MathUtils.damp(boat.y, y, heaveRate, delta);
    boat.z = MathUtils.damp(boat.z, z, trackRate, delta);

    const yawStep = shortestAngleDelta(rig.yaw, -headingRad) * (1 - Math.exp(-headingRate * delta));
    rig.yaw = normalizeAnglePi(rig.yaw + yawStep);
    offset.applyAxisAngle(UP, yawStep);

    const activeRate = isCinematic ? CINEMATIC_TRANSITION_RATE : PRESET_RATE;
    const blend = 1 - Math.exp(-activeRate * delta);

    if (!isCinematic || !cinematic.userYielded) {
      focus.lerp(view.focus, blend);
    }

    if (rig.transitioning && (!isCinematic || !cinematic.userYielded)) {
      // Spherical blending swings around the rig instead of cutting through it.
      const driftAngle = isCinematic
        ? activeCinematicShot.driftRateRadPerSec * cinematic.shotElapsedSec
        : 0;
      goal.setFromVector3(scratch.copy(view.offset).applyAxisAngle(UP, rig.yaw + driftAngle));
      current.setFromVector3(offset);
      const turn = shortestAngleDelta(current.theta, goal.theta);
      rig.transitioning =
        Math.abs(turn) + Math.abs(goal.phi - current.phi) > 1e-3 ||
        Math.abs(goal.radius - current.radius) > 1e-2;
      current.radius += (goal.radius - current.radius) * blend;
      current.phi += (goal.phi - current.phi) * blend;
      current.theta += turn * blend;
      offset.setFromSpherical(current);
    } else if (isCinematic && !cinematic.userYielded) {
      // Subtle slow helicopter drift while holding a cinematic shot until user takes orbit control.
      const dt = Number.isFinite(delta) && delta > 0 ? Math.min(delta, 0.25) : 0;
      offset.applyAxisAngle(UP, activeCinematicShot.driftRateRadPerSec * dt);
    }

    controls.target.copy(focus).applyAxisAngle(UP, rig.yaw).add(boat);
    camera.position.copy(controls.target).add(offset);

    waves.sampleInto(
      waveTarget,
      camera.position.x,
      camera.position.z,
      timestampSec,
      effectiveSeaState,
    );
    const clearanceM = isCockpit ? COCKPIT_WAVE_CLEARANCE_M : CAMERA_WAVE_CLEARANCE_M;
    const unclampedY = camera.position.y;
    camera.position.y = clampCameraAboveWave(unclampedY, waveTarget.elevationM, clearanceM);
    rig.lastClampLiftY = camera.position.y - unclampedY;

    const targetRoll = isCockpit ? computeCockpitRollRad(rollRad) : 0;
    rig.roll = MathUtils.damp(rig.roll, targetRoll, ROLL_RATE, delta);
    if (!isCockpit && Math.abs(rig.roll) < 1e-4) rig.roll = 0;

    if (rig.roll === 0) {
      camera.up.copy(UP);
    } else {
      viewDir.copy(controls.target).sub(camera.position);
      if (viewDir.lengthSq() > 1e-8) {
        viewDir.normalize();
        camera.up.copy(UP).applyAxisAngle(viewDir, rig.roll);
      } else {
        camera.up.copy(UP);
      }
    }
    camera.lookAt(controls.target);
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enablePan={false}
      minDistance={1.5}
      maxDistance={140}
      minPolarAngle={MIN_POLAR_ANGLE}
      maxPolarAngle={MAX_POLAR_ANGLE}
      onStart={() => {
        if (!rigRef.current) rigRef.current = createRigState();
        rigRef.current.transitioning = false;
        rigRef.current.orbited = true;
        yieldCinematicDirector(rigRef.current.cinematic);
      }}
    />
  );
}
