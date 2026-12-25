import { Suspense, lazy, useEffect } from "react";
import { useAppStore } from "@/store";
import { ErrorBoundary } from "../ErrorBoundary";
import { GlbSailboatModel } from "./GlbSailboatModel";

const LazyProceduralSailboatModel = lazy(() => import("./ProceduralSailboatModel"));

function SceneReadyReporter() {
  useEffect(() => {
    useAppStore.getState().setSceneReady(true);
  }, []);
  return null;
}

/** Loads the primary `.glb` sailboat and dynamically fetches the procedural loft fallback only on error. */
export function SailboatRig() {
  return (
    <ErrorBoundary
      fallback={
        <Suspense fallback={null}>
          <LazyProceduralSailboatModel />
          <SceneReadyReporter />
        </Suspense>
      }
    >
      <Suspense fallback={null}>
        <GlbSailboatModel />
        <SceneReadyReporter />
      </Suspense>
    </ErrorBoundary>
  );
}
