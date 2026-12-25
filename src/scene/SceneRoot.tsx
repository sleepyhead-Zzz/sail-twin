import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { Environment } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, FXAA, ToneMapping } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import { useTranslation } from "react-i18next";
import { NoToneMapping } from "three";
import type { GraphicsQuality } from "@/contracts";
import { useAppStore } from "@/store";
import { ErrorBoundary } from "./ErrorBoundary";
import { QualityGovernor } from "./QualityGovernor";
import { ENV_ASSETS } from "./assets";
import { OceanAudio } from "./audio/OceanAudio";
import { SailboatRig } from "./boat/SailboatRig";
import { BoatCameraRig } from "./camera/BoatCameraRig";
import { LiveDriver } from "./drivers/LiveDriver";
import { ReplayDriver } from "./drivers/ReplayDriver";
import { AirflowStreamlines } from "./effects/AirflowStreamlines";
import { CourseMarks } from "./effects/CourseMarks";
import { CourseOverlay3D } from "./effects/CourseOverlay3D";
import { ForceVectors3D } from "./effects/ForceVectors3D";
import { TacticalBowArc } from "./effects/TacticalBowArc";
import { TrackLine } from "./effects/TrackLine";
import { WakeAndSpray } from "./effects/WakeAndSpray";
import { WeatherRain } from "./effects/WeatherRain";
import { WindVectors } from "./effects/WindVectors";
import { OceanSurface } from "./ocean/OceanSurface";
import { PhysicsRig } from "./physics/PhysicsRig";
import { GamepadHelmBridge } from "./physics/useGamepadHelm";
import { useKeyboardHelm } from "./physics/useKeyboardHelm";
import { SkyDome } from "./sky/SkyDome";
import { SunLight } from "./sky/SunLight";
import { HDRI_YAW_RAD, getWeatherAtmosphere } from "./sky/atmosphere";
import { DistantCoastline } from "./world/DistantCoastline";
import { NearshoreHarbor } from "./world/harbor/NearshoreHarbor";

export interface GraphicsQualityProfile {
  readonly dpr: number | [number, number];
  readonly enableBloom: boolean;
  readonly composerMultisampling: number;
}

export function getGraphicsQualityProfile(quality: GraphicsQuality): GraphicsQualityProfile {
  switch (quality) {
    case "low":
      return { dpr: 1, enableBloom: false, composerMultisampling: 0 };
    case "medium":
      return { dpr: [1, 1.5], enableBloom: true, composerMultisampling: 2 };
    case "high":
      return { dpr: [1, 2], enableBloom: true, composerMultisampling: 4 };
  }
}

/** Shrinks the drawing buffer under load: the tier's ratio for this screen, then the scale. */
export function scaleDpr(
  dpr: GraphicsQualityProfile["dpr"],
  renderScale: number,
  devicePixelRatio: number,
): GraphicsQualityProfile["dpr"] {
  if (renderScale === 1) return dpr;
  if (typeof dpr === "number") return dpr * renderScale;
  return Math.min(Math.max(devicePixelRatio, dpr[0]), dpr[1]) * renderScale;
}

/** Subscribes a WebGL canvas to context loss/restore events, calling preventDefault on loss. */
export function bindWebGLContextHandlers(
  canvas: EventTarget,
  onContextLost: () => void,
  onContextRestored: () => void,
): () => void {
  const handleLost = (event: Event) => {
    event.preventDefault();
    onContextLost();
  };
  const handleRestored = () => {
    onContextRestored();
  };
  canvas.addEventListener("webglcontextlost", handleLost, false);
  canvas.addEventListener("webglcontextrestored", handleRestored, false);
  return () => {
    canvas.removeEventListener("webglcontextlost", handleLost, false);
    canvas.removeEventListener("webglcontextrestored", handleRestored, false);
  };
}

function WebGLContextMonitor({
  onContextLost,
  onContextRestored,
}: {
  readonly onContextLost: () => void;
  readonly onContextRestored: () => void;
}) {
  const gl = useThree((state) => state.gl);
  useEffect(
    () => bindWebGLContextHandlers(gl.domElement, onContextLost, onContextRestored),
    [gl, onContextLost, onContextRestored],
  );
  return null;
}

export function SceneUnavailable() {
  const { t } = useTranslation();
  useEffect(() => {
    useAppStore.getState().setSceneReady(true);
  }, []);
  return (
    <div className="pointer-events-auto fixed inset-0 z-40 grid place-items-center bg-slate-950 p-6">
      <div
        role="alert"
        data-testid="scene-unavailable"
        className="max-w-sm rounded-xl border border-white/10 bg-slate-900/72 px-6 py-5 text-center shadow-2xl backdrop-blur-md"
      >
        <p className="text-sm font-semibold text-slate-100">{t("scene.unavailableTitle")}</p>
        <p className="mt-2 text-xs leading-relaxed text-slate-300">{t("scene.unavailableBody")}</p>
      </div>
    </div>
  );
}

function WebGLContextRecoveryOverlay({ onRetry }: { readonly onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="pointer-events-auto fixed inset-0 z-40 grid place-items-center bg-slate-950/80 p-6 backdrop-blur-md">
      <div
        role="status"
        aria-live="polite"
        data-testid="webgl-context-lost"
        className="max-w-sm rounded-xl border border-amber-400/30 bg-slate-900/85 px-6 py-5 text-center shadow-2xl"
      >
        <p className="text-sm font-semibold text-amber-300">{t("scene.contextLostTitle")}</p>
        <p className="mt-2 text-xs leading-relaxed text-slate-300">{t("scene.contextLostBody")}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 rounded-lg border border-cyan-400/40 bg-cyan-500/20 px-4 py-1.5 text-xs font-medium text-cyan-200 transition hover:bg-cyan-500/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400"
        >
          {t("scene.reload3d")}
        </button>
      </div>
    </div>
  );
}

/** Image-based light from the golden-hour HDRI in golden mode, or from the live procedural sky. */
function SkyLight() {
  const weather = useAppStore((state) => state.weatherPreset);
  const graphicsQuality = useAppStore((state) => state.graphicsQuality);
  const resolution = graphicsQuality === "low" ? 128 : 256;
  // The sky is baked once per mount, so a cloud photograph that arrives later needs a fresh one.
  const [lateCloudCount, setLateCloudCount] = useState(0);
  const handleCloudTextureReady = useCallback(() => setLateCloudCount((n) => n + 1), []);
  const spec = getWeatherAtmosphere(weather);
  const proceduralSky = (
    <Environment
      key={`${weather}-${resolution}-${lateCloudCount}`}
      frames={1}
      resolution={resolution}
      environmentIntensity={spec.environmentIntensity}
    >
      <SkyDome staticPreset={weather} onCloudTextureReady={handleCloudTextureReady} />
    </Environment>
  );
  if (weather !== "golden") return proceduralSky;
  return (
    <ErrorBoundary fallback={proceduralSky}>
      <Suspense fallback={proceduralSky}>
        <Environment
          files={ENV_ASSETS.oceanGoldenHdr}
          environmentIntensity={spec.environmentIntensity}
          environmentRotation={[0, HDRI_YAW_RAD, 0]}
        />
      </Suspense>
    </ErrorBoundary>
  );
}

const LazyGhostSailboat = lazy(() =>
  import("./boat/GhostSailboat").then((mod) => ({ default: mod.GhostSailboat })),
);

export function GhostFleetGate() {
  const hasGhosts = useAppStore(
    (state) => state.comparisonTracks.length > 0 || state.ghostDatasetId !== null,
  );
  if (!hasGhosts) return null;
  return (
    <ErrorBoundary fallback={null}>
      <Suspense fallback={null}>
        <LazyGhostSailboat />
      </Suspense>
    </ErrorBoundary>
  );
}

function WeatherEnvironmentLights() {
  const weather = useAppStore((state) => state.weatherPreset);
  const spec = getWeatherAtmosphere(weather);
  return (
    <>
      <fogExp2 attach="fog" args={[spec.horizonColor, spec.fogDensity]} />
      <hemisphereLight args={[spec.hemiSkyColor, spec.hemiGroundColor, spec.hemiIntensity]} />
    </>
  );
}

export function SceneRoot() {
  useKeyboardHelm();
  const quality = useAppStore((state) => state.graphicsQuality);
  const renderScale = useAppStore((state) => state.renderScale);
  const qualityProfile = getGraphicsQualityProfile(quality);
  const [contextLost, setContextLost] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState(0);
  const handleContextLost = useCallback(() => setContextLost(true), []);
  const handleContextRestored = useCallback(() => setContextLost(false), []);
  const handleRetry = useCallback(() => {
    useAppStore.getState().setSceneReady(false);
    setContextLost(false);
    setRecoveryKey((n) => n + 1);
  }, []);

  return (
    <>
      <ErrorBoundary fallback={<SceneUnavailable />}>
        <div className="fixed inset-0 z-0 touch-none">
          <Canvas
            key={recoveryKey}
            shadows
            dpr={scaleDpr(qualityProfile.dpr, renderScale, window.devicePixelRatio)}
            gl={{ antialias: false, toneMapping: NoToneMapping }}
            camera={{ fov: 45, near: 0.2, far: 1500, position: [14, 7, 16] }}
          >
            <WebGLContextMonitor
              onContextLost={handleContextLost}
              onContextRestored={handleContextRestored}
            />
            <WeatherEnvironmentLights />
            <SunLight />
            <SkyDome />
            <SkyLight />
            <QualityGovernor />

            <GamepadHelmBridge />
            <ReplayDriver />
            <LiveDriver />
            <PhysicsRig />
            <OceanSurface />
            <DistantCoastline />
            <NearshoreHarbor />
            <SailboatRig />
            <GhostFleetGate />
            <WakeAndSpray />
            <WeatherRain />
            <CourseMarks />
            <CourseOverlay3D />
            <TacticalBowArc />
            <TrackLine />
            <AirflowStreamlines />
            <ForceVectors3D />
            <WindVectors />
            <BoatCameraRig />
            <OceanAudio />

            {/* Every tier tone maps once. Low trades bloom and MSAA for a cheap FXAA pass. */}
            {qualityProfile.enableBloom ? (
              <EffectComposer
                key={`bloom-${qualityProfile.composerMultisampling}`}
                multisampling={qualityProfile.composerMultisampling}
              >
                <Bloom
                  mipmapBlur
                  luminanceThreshold={1.15}
                  luminanceSmoothing={0.25}
                  intensity={0.32}
                />
                <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
              </EffectComposer>
            ) : (
              <EffectComposer key="tonemap-only" multisampling={0}>
                <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
                <FXAA />
              </EffectComposer>
            )}
          </Canvas>
        </div>
      </ErrorBoundary>
      {contextLost && <WebGLContextRecoveryOverlay onRetry={handleRetry} />}
    </>
  );
}
