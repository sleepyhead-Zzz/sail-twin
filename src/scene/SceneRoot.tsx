import { Suspense } from "react";
import { Environment } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { Bloom, EffectComposer, ToneMapping } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import { NoToneMapping } from "three";
import { ErrorBoundary } from "./ErrorBoundary";
import { SailboatRig } from "./boat/SailboatRig";
import { BoatCameraRig } from "./camera/BoatCameraRig";
import { ReplayDriver } from "./drivers/ReplayDriver";
import { CourseMarks } from "./effects/CourseMarks";
import { TrackLine } from "./effects/TrackLine";
import { WakeAndSpray } from "./effects/WakeAndSpray";
import { WindVectors } from "./effects/WindVectors";
import { OceanSurface } from "./ocean/OceanSurface";
import { PhysicsRig } from "./physics/PhysicsRig";
import { useKeyboardHelm } from "./physics/useKeyboardHelm";
import { SkyDome } from "./sky/SkyDome";
import { SunLight } from "./sky/SunLight";
import { ENVIRONMENT_INTENSITY, FOG_DENSITY, HDRI_YAW_RAD, HORIZON_COLOR } from "./sky/atmosphere";

function SceneUnavailable() {
  return (
    <div className="grid size-full place-items-center bg-slate-950 p-6">
      <div
        role="alert"
        data-testid="scene-unavailable"
        className="max-w-sm rounded-xl border border-white/10 bg-slate-900/72 px-6 py-5 text-center shadow-2xl backdrop-blur-md"
      >
        <p className="text-sm font-semibold text-slate-100">3D view unavailable</p>
        <p className="mt-2 text-xs leading-relaxed text-slate-300">
          The scene could not start, most often because WebGL 2 is off. Turn on hardware
          acceleration, or open the page in a current version of Chrome, Edge, Firefox or Safari.
          Telemetry still works.
        </p>
      </div>
    </div>
  );
}

/** Image-based light from the golden-hour HDRI, or from the procedural sky without it. */
function SkyLight() {
  const proceduralSky = (
    <Environment frames={1} resolution={128} environmentIntensity={ENVIRONMENT_INTENSITY}>
      <SkyDome />
    </Environment>
  );
  return (
    <ErrorBoundary fallback={proceduralSky}>
      <Suspense fallback={proceduralSky}>
        <Environment
          files="/env/ocean_golden.hdr"
          environmentIntensity={ENVIRONMENT_INTENSITY}
          environmentRotation={[0, HDRI_YAW_RAD, 0]}
        />
      </Suspense>
    </ErrorBoundary>
  );
}

export function SceneRoot() {
  useKeyboardHelm();
  return (
    <div className="fixed inset-0">
      <ErrorBoundary fallback={<SceneUnavailable />}>
        <Canvas
          shadows
          dpr={[1, 2]}
          gl={{ antialias: true, toneMapping: NoToneMapping }}
          camera={{ fov: 45, near: 0.2, far: 1500, position: [14, 7, 16] }}
        >
          <fogExp2 attach="fog" args={[HORIZON_COLOR, FOG_DENSITY]} />
          <hemisphereLight args={["#cfe6f7", "#1c5166", 0.2]} />
          <SunLight />
          <SkyDome />
          <SkyLight />

          <ReplayDriver />
          <PhysicsRig />
          <OceanSurface />
          <SailboatRig />
          <WakeAndSpray />
          <CourseMarks />
          <TrackLine />
          <WindVectors />
          <BoatCameraRig />

          {/* The scene stays in linear HDR; tone mapping happens once, after bloom. */}
          <EffectComposer multisampling={4}>
            <Bloom
              mipmapBlur
              luminanceThreshold={1.15}
              luminanceSmoothing={0.25}
              intensity={0.32}
            />
            <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
          </EffectComposer>
        </Canvas>
      </ErrorBoundary>
    </div>
  );
}
