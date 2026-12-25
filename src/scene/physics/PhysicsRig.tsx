import { Suspense, lazy, useCallback, useEffect, useSyncExternalStore } from "react";
import { useAppStore } from "@/store";
import { ErrorBoundary } from "../ErrorBoundary";

export { createPoseReader, estimateAngularVelocityFromHistory, handoffPose } from "./poseHandoff";

const LazyPhysicsWorld = lazy(() => import("./PhysicsWorld"));

const getMode = () => useAppStore.getState().mode;

function isPhysicsMode(mode: string): boolean {
  return mode === "simulation" || mode === "training";
}

/** Reports loading state while the lazy Rapier chunk or WASM initializer is suspended. */
function PhysicsLoadingReporter() {
  useEffect(() => {
    const { physicsEngineStatus, setPhysicsEngineStatus } = useAppStore.getState();
    if (physicsEngineStatus !== "ready" && physicsEngineStatus !== "loading") {
      setPhysicsEngineStatus("loading");
    }
  }, []);
  return null;
}

/**
 * Thin lazy-loading physics shell.
 * Never imports `@react-three/rapier` statically so replay/live first paint downloads zero WASM.
 */
export function PhysicsRig() {
  const mode = useSyncExternalStore(useAppStore.subscribe, getMode);
  const active = isPhysicsMode(mode);

  useEffect(() => {
    const { physicsEngineStatus, setPhysicsEngineStatus } = useAppStore.getState();
    if (!active) {
      if (physicsEngineStatus !== "idle") setPhysicsEngineStatus("idle");
      return;
    }
    if (physicsEngineStatus === "idle" || physicsEngineStatus === "error") {
      setPhysicsEngineStatus("loading");
    }
  }, [active]);

  const handleError = useCallback(() => {
    useAppStore.getState().setPhysicsEngineStatus("error");
  }, []);

  if (!active) return null;

  return (
    <ErrorBoundary fallback={null} onError={handleError}>
      <Suspense fallback={<PhysicsLoadingReporter />}>
        <LazyPhysicsWorld />
      </Suspense>
    </ErrorBoundary>
  );
}
