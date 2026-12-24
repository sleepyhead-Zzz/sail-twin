import { Suspense, useMemo, useRef } from "react";
import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import type { Group } from "three";
import { createWaveFieldSampler } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { ErrorBoundary } from "../ErrorBoundary";
import { COURSE_MARK_POSITIONS, leanOnWater } from "./wakeMath";

const MODEL_URL = "/models/buoy.glb";

function FloatingMarks() {
  const { scene } = useGLTF(MODEL_URL, false, false);
  const marks = useMemo(
    () => COURSE_MARK_POSITIONS.map((position) => ({ ...position, model: scene.clone() })),
    [scene],
  );
  const groupRef = useRef<Group>(null);
  const waves = useMemo(() => createWaveFieldSampler(), []);
  const waterRef = useRef({ elevationM: 0, slopeX: 0, slopeZ: 0 });

  useFrame(() => {
    const group = groupRef.current;
    if (!group) return;
    const water = waterRef.current;
    const { timestampSec } = telemetryChannel.getLiveFrame();
    const { seaState } = useAppStore.getState();
    for (let i = 0; i < group.children.length; i++) {
      const mark = group.children[i]!;
      waves.sampleInto(water, mark.position.x, mark.position.z, timestampSec, seaState);
      mark.position.y = water.elevationM;
      leanOnWater(mark.rotation, water);
    }
  });

  return (
    <group ref={groupRef}>
      {marks.map(({ x, z, model }) => (
        <primitive key={model.uuid} object={model} position={[x, 0, z]} />
      ))}
    </group>
  );
}

/** Racing marks belong to the built-in course, so an imported voyage never shows them. */
export function CourseMarks() {
  const visible = useAppStore(
    (state) => state.mode === "simulation" || state.activeDatasetMeta?.source === "builtin",
  );
  if (!visible) return null;
  return (
    <ErrorBoundary fallback={null}>
      <Suspense fallback={null}>
        <FloatingMarks />
      </Suspense>
    </ErrorBoundary>
  );
}
