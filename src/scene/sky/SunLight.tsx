import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type { DirectionalLight } from "three";
import type { GraphicsQuality } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { SUN_COLOR, SUN_INTENSITY, atmosphereUniforms } from "./atmosphere";

const SUN_DISTANCE_M = 60;
/** Half extent of the shadow frustum, centred halfway up the rig. */
const SHADOW_HALF_M = 12;
const RIG_CENTER_Y = 7;

export function shadowMapSizeForQuality(quality: GraphicsQuality): number {
  switch (quality) {
    case "low":
      return 512;
    case "medium":
      return 1024;
    case "high":
      return 2048;
  }
}

/** Sunlight whose direction, color, intensity, and shadow frustum follow weather and boat motion. */
export function SunLight() {
  const lightRef = useRef<DirectionalLight>(null);
  const quality = useAppStore((state) => state.graphicsQuality);
  const mapSize = shadowMapSizeForQuality(quality);

  useFrame(() => {
    const light = lightRef.current;
    if (!light) return;
    const { x, z } = telemetryChannel.getLiveFrame();
    const { uSunDir, uSunColor, uSunIntensity } = atmosphereUniforms.uniforms;
    light.target.position.set(x, RIG_CENTER_Y, z);
    light.target.updateMatrixWorld();
    light.position.copy(light.target.position).addScaledVector(uSunDir.value, SUN_DISTANCE_M);
    light.color.copy(uSunColor.value);
    light.intensity = uSunIntensity.value;
  });

  return (
    <directionalLight
      key={mapSize}
      ref={lightRef}
      color={SUN_COLOR}
      intensity={SUN_INTENSITY}
      castShadow
      shadow-mapSize={[mapSize, mapSize]}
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
