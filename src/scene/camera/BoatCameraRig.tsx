import { useRef, type ComponentRef } from "react";
import { OrbitControls } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { MathUtils, Spherical, Vector3 } from "three";
import type { CameraPreset } from "@/contracts";
import { normalizeAnglePi, shortestAngleDelta } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";

interface PresetView {
  /** Look-at point in the boat's level heading frame (+X starboard, -Z forward). */
  readonly focus: Vector3;
  /** Camera position relative to the focus, in the same frame. */
  readonly offset: Vector3;
}

const PRESET_VIEWS: Readonly<Record<CameraPreset, PresetView>> = {
  // High and far enough back to keep the wind arrows above the masthead in view.
  chase: { focus: new Vector3(0, 6.6, 0), offset: new Vector3(14, 4.4, 27.5) },
  stern: { focus: new Vector3(0, 2.7, -1), offset: new Vector3(1.3, 1.7, 11.5) },
  overview: { focus: new Vector3(0, 2, 0), offset: new Vector3(26, 36, 38) },
};

const UP = new Vector3(0, 1, 0);
const SEEK_JUMP_M = 20;
const TRACK_RATE = 7;
/** Slower than the swell, so the camera does not bob with every wave. */
const HEAVE_RATE = 1;
const HEADING_RATE = 1.6;
const PRESET_RATE = 3.2;

function createRigState() {
  return {
    preset: null as CameraPreset | null,
    transitioning: false,
    boat: new Vector3(),
    focus: new Vector3(),
    yaw: 0,
    offset: new Vector3(),
    scratch: new Vector3(),
    current: new Spherical(),
    goal: new Spherical(),
  };
}

export function BoatCameraRig() {
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  const rigRef = useRef(createRigState());

  // Runs after OrbitControls (-1), adding boat motion on top of the user's orbit.
  useFrame(({ camera }, delta) => {
    const controls = controlsRef.current;
    const rig = rigRef.current;
    if (!controls) return;
    const { x, y, z, headingRad } = telemetryChannel.getLiveFrame();
    const { cameraPreset } = useAppStore.getState();
    const view = PRESET_VIEWS[cameraPreset];
    const { boat, focus, offset, scratch, current, goal } = rig;

    if (rig.preset === null) {
      boat.set(x, 0, z);
      rig.yaw = -headingRad;
      focus.copy(view.focus);
      offset.copy(view.offset).applyAxisAngle(UP, rig.yaw);
    } else {
      offset.copy(camera.position).sub(controls.target);
      if (cameraPreset !== rig.preset) rig.transitioning = true;
    }
    rig.preset = cameraPreset;

    if (Math.hypot(x - boat.x, z - boat.z) > SEEK_JUMP_M) boat.set(x, y, z);
    boat.x = MathUtils.damp(boat.x, x, TRACK_RATE, delta);
    boat.y = MathUtils.damp(boat.y, y, HEAVE_RATE, delta);
    boat.z = MathUtils.damp(boat.z, z, TRACK_RATE, delta);

    const yawStep =
      shortestAngleDelta(rig.yaw, -headingRad) * (1 - Math.exp(-HEADING_RATE * delta));
    rig.yaw = normalizeAnglePi(rig.yaw + yawStep);
    offset.applyAxisAngle(UP, yawStep);

    const blend = 1 - Math.exp(-PRESET_RATE * delta);
    focus.lerp(view.focus, blend);
    if (rig.transitioning) {
      // Spherical blending swings around the rig instead of cutting through it.
      goal.setFromVector3(scratch.copy(view.offset).applyAxisAngle(UP, rig.yaw));
      current.setFromVector3(offset);
      const turn = shortestAngleDelta(current.theta, goal.theta);
      rig.transitioning =
        Math.abs(turn) + Math.abs(goal.phi - current.phi) > 1e-3 ||
        Math.abs(goal.radius - current.radius) > 1e-2;
      current.radius += (goal.radius - current.radius) * blend;
      current.phi += (goal.phi - current.phi) * blend;
      current.theta += turn * blend;
      offset.setFromSpherical(current);
    }

    controls.target.copy(focus).applyAxisAngle(UP, rig.yaw).add(boat);
    camera.position.copy(controls.target).add(offset);
    camera.up.copy(UP);
    camera.lookAt(controls.target);
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enablePan={false}
      minDistance={5}
      maxDistance={140}
      minPolarAngle={0.15}
      maxPolarAngle={1.52}
      onStart={() => {
        rigRef.current.transitioning = false;
      }}
    />
  );
}
