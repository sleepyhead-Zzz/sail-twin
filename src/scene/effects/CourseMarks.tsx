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
import { createWaveFieldSampler, resolveCourseMarkPhysicsGeometry } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { ErrorBoundary } from "../ErrorBoundary";
import { resolveEffectiveSeaState } from "../ocean/waveUniforms";
import {
  applyMarkWaveTilt,
  resolveMarkModelUrl,
  resolveMarkThreeYawRad,
  resolveMarkWaveTiltFollow,
  type MarkModelUrl,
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

function RoleMarkGlb({ url }: { readonly url: MarkModelUrl }) {
  const { scene } = useGLTF(url, false, false);
  const cloned = useMemo(() => scene.clone(), [scene]);
  return <primitive object={cloned} />;
}

function ProceduralCourseMarkFallback({ mark }: { readonly mark: CourseMarkSpec }) {
  const geometry = useMemo(() => resolveCourseMarkPhysicsGeometry(mark), [mark]);
  if (geometry.kind === "boat-hull") {
    const { x, y, z } = geometry.halfExtents;
    return (
      <group>
        <mesh position={[0, geometry.centerY, 0]} castShadow>
          <boxGeometry args={[x * 2, y * 1.4, z * 2]} />
          <meshStandardMaterial color="#eef2f6" roughness={0.25} metalness={0.05} />
        </mesh>
        <mesh position={[0, y * 1.65, -z * 0.05]} castShadow>
          <boxGeometry args={[x * 1.25, y * 1.15, z * 0.65]} />
          <meshStandardMaterial color={mark.color ?? "#f97316"} roughness={0.35} metalness={0.05} />
        </mesh>
      </group>
    );
  }
  return (
    <mesh position={[0, geometry.centerY, 0]} castShadow>
      <cylinderGeometry
        args={[geometry.radius * 0.72, geometry.radius, geometry.halfHeight * 2, 16]}
      />
      <meshStandardMaterial color={mark.color ?? "#f97316"} roughness={0.45} metalness={0.1} />
    </mesh>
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
  const waterRef = useRef({ elevationM: 0, slopeX: 0, slopeZ: 0 });

  useFrame(() => {
    const group = groupRef.current;
    if (!group) return;
    const water = waterRef.current;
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
            <ErrorBoundary fallback={<ProceduralCourseMarkFallback mark={mark} />}>
              <Suspense fallback={<ProceduralCourseMarkFallback mark={mark} />}>
                <RoleMarkGlb url={url} />
              </Suspense>
            </ErrorBoundary>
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
