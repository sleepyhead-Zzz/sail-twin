import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type { DirectionalLight } from "three";
import { telemetryChannel } from "@/store";
import { SUN_COLOR, SUN_DIRECTION, SUN_INTENSITY } from "./atmosphere";

const SUN_DISTANCE_M = 60;
/** Half extent of the shadow frustum, centred halfway up the rig. */
const SHADOW_HALF_M = 12;
const RIG_CENTER_Y = 7;

/** Sunlight whose shadow frustum travels with the boat. */
export function SunLight() {
  const lightRef = useRef<DirectionalLight>(null);

  useFrame(() => {
    const light = lightRef.current;
    if (!light) return;
    const { x, z } = telemetryChannel.getLiveFrame();
    light.target.position.set(x, RIG_CENTER_Y, z);
    light.target.updateMatrixWorld();
    light.position.copy(light.target.position).addScaledVector(SUN_DIRECTION, SUN_DISTANCE_M);
  });

  return (
    <directionalLight
      ref={lightRef}
      color={SUN_COLOR}
      intensity={SUN_INTENSITY}
      castShadow
      shadow-mapSize={[2048, 2048]}
      shadow-bias={-0.0003}
      shadow-normalBias={0.03}
      shadow-camera-left={-SHADOW_HALF_M}
      shadow-camera-right={SHADOW_HALF_M}
      shadow-camera-top={SHADOW_HALF_M}
      shadow-camera-bottom={-SHADOW_HALF_M}
      shadow-camera-near={20}
      shadow-camera-far={100}
    />
  );
}
