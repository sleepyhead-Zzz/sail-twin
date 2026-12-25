import { Suspense, useEffect } from "react";
import { useEnvironment } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import {
  Mesh,
  PMREMGenerator,
  Scene,
  SphereGeometry,
  type Texture,
  type WebGLRenderTarget,
} from "three";
import type { WeatherPresetId } from "@/contracts";
import { useAppStore } from "@/store";
import { ErrorBoundary } from "../ErrorBoundary";
import { ENV_ASSETS } from "../assets";
import { useDisposable } from "../useDisposable";
import { createSkyAssets } from "./SkyDome";
import { HDRI_YAW_RAD, atmosphereUniforms } from "./atmosphere";
import { CLOUD_ORDER, skyClouds } from "./clouds";

/** Every weather is filtered at this size: one shared layout, so no material ever recompiles. */
const ENVIRONMENT_SIZE = 256;
/** Frames between background bakes, so that at most one lands in any frame. */
const IDLE_BAKE_INTERVAL = 20;

interface Bake {
  readonly target: WebGLRenderTarget;
  /** The cloud panorama was in place, so there is nothing left to wait for. */
  readonly complete: boolean;
  readonly isPhotograph: boolean;
}

/**
 * Image-based light for all four weathers, filtered once each and then only swapped.
 * The current weather is baked first; the rest follow while the scene is idle.
 */
export function createEnvironmentLibrary(
  pmrem: Pick<PMREMGenerator, "fromScene" | "fromEquirectangular" | "dispose">,
) {
  const dome = new SphereGeometry(100, 32, 24);
  const bakes = new Map<WeatherPresetId, Bake>();
  let photograph: Texture | null = null;
  let framesSinceBake = 0;

  function isStale(preset: WeatherPresetId): boolean {
    const bake = bakes.get(preset);
    if (!bake) return true;
    if (preset === "golden" && photograph) return !bake.isPhotograph;
    const cloudsLoaded = skyClouds.uCloudLoaded.value.getComponent(CLOUD_ORDER.indexOf(preset)) > 0;
    return !bake.complete && cloudsLoaded;
  }

  function bake(preset: WeatherPresetId): void {
    const previous = bakes.get(preset);
    if (preset === "golden" && photograph) {
      const target = pmrem.fromEquirectangular(photograph);
      bakes.set(preset, { target, complete: true, isPhotograph: true });
    } else {
      const sky = createSkyAssets(preset, skyClouds);
      const scene = new Scene();
      scene.add(new Mesh(dome, sky.material));
      const complete = skyClouds.uCloudLoaded.value.getComponent(CLOUD_ORDER.indexOf(preset)) > 0;
      const target = pmrem.fromScene(scene, 0, 0.1, 200, { size: ENVIRONMENT_SIZE });
      sky.dispose();
      bakes.set(preset, { target, complete, isPhotograph: false });
    }
    previous?.target.dispose();
  }

  return {
    setPhotograph(texture: Texture | null) {
      photograph = texture;
    },
    /** Bakes at most one environment, then returns the one to light the scene with. */
    advance(current: WeatherPresetId): Bake {
      framesSinceBake++;
      if (isStale(current)) {
        bake(current);
        framesSinceBake = 0;
      } else if (framesSinceBake >= IDLE_BAKE_INTERVAL) {
        framesSinceBake = 0;
        for (const preset of CLOUD_ORDER) {
          if (!isStale(preset)) continue;
          bake(preset);
          break;
        }
      }
      return bakes.get(current)!;
    },
    dispose() {
      for (const { target } of bakes.values()) target.dispose();
      bakes.clear();
      dome.dispose();
      pmrem.dispose();
    },
  };
}

type EnvironmentLibrary = ReturnType<typeof createEnvironmentLibrary>;

function GoldenPhotograph({ library }: { readonly library: EnvironmentLibrary }) {
  const texture = useEnvironment({ files: ENV_ASSETS.oceanGoldenHdr });
  useEffect(() => {
    library.setPhotograph(texture);
    return () => library.setPhotograph(null);
  }, [library, texture]);
  return null;
}

/** Lights the boat from the golden-hour HDRI in golden mode, and from the procedural sky otherwise. */
export function SkyLight() {
  const gl = useThree((state) => state.gl);
  const library = useDisposable(() => createEnvironmentLibrary(new PMREMGenerator(gl)), [gl]);

  useFrame(({ scene }) => {
    const { target, isPhotograph } = library.advance(useAppStore.getState().weatherPreset);
    scene.environment = target.texture;
    scene.environmentIntensity = atmosphereUniforms.uniforms.uEnvIntensity.value;
    scene.environmentRotation.y = isPhotograph ? HDRI_YAW_RAD : 0;
  });

  return (
    <ErrorBoundary fallback={null}>
      <Suspense fallback={null}>
        <GoldenPhotograph library={library} />
      </Suspense>
    </ErrorBoundary>
  );
}
