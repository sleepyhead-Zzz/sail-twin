import { Suspense, useMemo, useRef } from "react";
import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import type { Group } from "three";
import {
  DEFAULT_COURSE_SPEC,
  type AppMode,
  type CourseMarkSpec,
  type DatasetSourceKind,
  type PhysicsEngineStatus,
} from "@/contracts";
import { createWaveFieldSampler } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { ErrorBoundary } from "../ErrorBoundary";
import { resolveEffectiveSeaState } from "../ocean/waveUniforms";
import { leanOnWater } from "./wakeMath";

const MODEL_URL = "/models/buoy.glb";

export interface VisualCourseMarksQuery {
  readonly mode: AppMode;
  readonly physicsEngineStatus: PhysicsEngineStatus;
  readonly source: DatasetSourceKind | undefined;
  readonly courseId: string;
  readonly markCount: number;
  readonly courseOverlayVisible: boolean;
}

/**
 * Determines whether non-physics wave-following visual course buoys should render.
 * - In simulation/training, visual buoys stay visible until Rapier `TetheredBuoyBody` is ready.
 * - In replay/live, buoys respect `layers.courseOverlay` and appear for live, built-in, recorded
 *   debriefs, and non-default courses (never cluttering generic imported voyages on default sea).
 */
export function shouldShowVisualCourseMarks({
  mode,
  physicsEngineStatus,
  source,
  courseId,
  markCount,
  courseOverlayVisible,
}: VisualCourseMarksQuery): boolean {
  if (markCount === 0) return false;
  const isPhysicsMode = mode === "simulation" || mode === "training";
  if (isPhysicsMode) {
    return physicsEngineStatus !== "ready";
  }
  return (
    courseOverlayVisible &&
    (mode === "live" ||
      source === "builtin" ||
      source === "recorded" ||
      courseId !== DEFAULT_COURSE_SPEC.id)
  );
}

function FloatingMarks({ marksSpec }: { readonly marksSpec: readonly CourseMarkSpec[] }) {
  const { scene } = useGLTF(MODEL_URL, false, false);
  const marks = useMemo(
    () =>
      marksSpec.map((mark) => ({
        id: mark.id,
        x: mark.anchorX,
        z: mark.anchorZ,
        model: scene.clone(),
      })),
    [marksSpec, scene],
  );
  const groupRef = useRef<Group>(null);
  const waves = useMemo(() => createWaveFieldSampler(), []);
  const waterRef = useRef({ elevationM: 0, slopeX: 0, slopeZ: 0 });

  useFrame(() => {
    const group = groupRef.current;
    if (!group) return;
    const water = waterRef.current;
    const { timestampSec } = telemetryChannel.getLiveFrame();
    const { mode, seaState, activeDataset } = useAppStore.getState();
    const effectiveSea = resolveEffectiveSeaState(mode, seaState, activeDataset);
    for (let i = 0; i < group.children.length; i++) {
      const mark = group.children[i]!;
      waves.sampleInto(water, mark.position.x, mark.position.z, timestampSec, effectiveSea);
      mark.position.y = water.elevationM;
      leanOnWater(mark.rotation, water);
    }
  });

  return (
    <group ref={groupRef}>
      {marks.map(({ id, x, z, model }) => (
        <primitive key={id} object={model} position={[x, 0, z]} />
      ))}
    </group>
  );
}

/**
 * Renders wave-following course marks in replay/live mode (and while Rapier is still loading).
 * Once PhysicsWorld is ready in simulation/training mode, TetheredBuoyBody owns the live 3D buoys.
 */
export function CourseMarks() {
  const mode = useAppStore((state) => state.mode);
  const physicsEngineStatus = useAppStore((state) => state.physicsEngineStatus);
  const source = useAppStore((state) => state.activeDatasetMeta?.source);
  const courseId = useAppStore((state) => state.activeCourse.id);
  const marksSpec = useAppStore((state) => state.activeCourse.marks);
  const courseOverlayVisible = useAppStore((state) => state.layers.courseOverlay);

  const visible = shouldShowVisualCourseMarks({
    mode,
    physicsEngineStatus,
    source,
    courseId,
    markCount: marksSpec.length,
    courseOverlayVisible,
  });
  if (!visible) return null;

  return (
    <ErrorBoundary fallback={null}>
      <Suspense fallback={null}>
        <FloatingMarks marksSpec={marksSpec} />
      </Suspense>
    </ErrorBoundary>
  );
}
