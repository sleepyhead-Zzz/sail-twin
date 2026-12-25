import { useMemo, useRef } from "react";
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
import { resolveEffectiveSeaState } from "../ocean/waveUniforms";
import { CourseMarkVisual } from "./CourseMarkVisual";
import {
  applyMarkWaveTilt,
  resolveMarkModelUrl,
  resolveMarkThreeYawRad,
  resolveMarkWaveTiltFollow,
} from "./markAssets";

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
  const markConfigs = useMemo(
    () =>
      marksSpec.map((mark) => ({
        mark,
        url: resolveMarkModelUrl(mark.role),
        tiltFollow: resolveMarkWaveTiltFollow(mark.role),
        yawRad: resolveMarkThreeYawRad(mark),
      })),
    [marksSpec],
  );
  const groupRef = useRef<Group>(null);
  const waves = useMemo(() => createWaveFieldSampler(), []);
  const waterRef = useRef<{ elevationM: number; slopeX: number; slopeZ: number } | null>(null);

  useFrame(() => {
    const group = groupRef.current;
    if (!group) return;
    const water = (waterRef.current ??= { elevationM: 0, slopeX: 0, slopeZ: 0 });
    const { timestampSec } = telemetryChannel.getLiveFrame();
    const { mode, seaState, activeDataset } = useAppStore.getState();
    const effectiveSea = resolveEffectiveSeaState(mode, seaState, activeDataset);
    const count = Math.min(group.children.length, markConfigs.length);
    for (let i = 0; i < count; i++) {
      const node = group.children[i]!;
      const { tiltFollow } = markConfigs[i]!;
      waves.sampleInto(water, node.position.x, node.position.z, timestampSec, effectiveSea);
      node.position.y = water.elevationM;
      applyMarkWaveTilt(node.rotation, water, tiltFollow);
    }
  });

  return (
    <group ref={groupRef}>
      {markConfigs.map(({ mark, url, yawRad }) => (
        <group key={mark.id} position={[mark.anchorX, 0, mark.anchorZ]}>
          <group rotation={[0, yawRad, 0]}>
            <CourseMarkVisual mark={mark} url={url} />
          </group>
        </group>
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

  return <FloatingMarks marksSpec={marksSpec} />;
}
