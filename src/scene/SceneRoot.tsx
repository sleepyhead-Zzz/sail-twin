import { Environment } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { ACESFilmicToneMapping } from "three";
import { SailboatRig } from "./boat/SailboatRig";
import { BoatCameraRig } from "./camera/BoatCameraRig";
import { ReplayDriver } from "./drivers/ReplayDriver";
import { TrackLine } from "./effects/TrackLine";
import { OceanSurface } from "./ocean/OceanSurface";
import { PhysicsRig } from "./physics/PhysicsRig";
import { useKeyboardHelm } from "./physics/useKeyboardHelm";
import { SkyDome } from "./sky/SkyDome";
import { SunLight } from "./sky/SunLight";
import { FOG_DENSITY, HORIZON_COLOR } from "./sky/atmosphere";

export function SceneRoot() {
  useKeyboardHelm();
  return (
    <div className="fixed inset-0">
      <Canvas
        shadows
        dpr={[1, 2]}
        gl={{
          antialias: true,
          toneMapping: ACESFilmicToneMapping,
          toneMappingExposure: 1.05,
        }}
        camera={{ fov: 45, near: 0.2, far: 1500, position: [14, 7, 16] }}
      >
        <fogExp2 attach="fog" args={[HORIZON_COLOR, FOG_DENSITY]} />
        <hemisphereLight args={["#cfe6f7", "#1c5166", 0.7]} />
        <SunLight />
        <SkyDome />
        {/* One-off image-based light captured from the procedural sky. */}
        <Environment frames={1} resolution={128} environmentIntensity={0.55}>
          <SkyDome />
        </Environment>

        <ReplayDriver />
        <PhysicsRig />
        <OceanSurface />
        <SailboatRig />
        <TrackLine />
        <BoatCameraRig />
      </Canvas>
    </div>
  );
}
