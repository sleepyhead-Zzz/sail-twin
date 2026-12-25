import { Suspense, useMemo } from "react";
import { useGLTF } from "@react-three/drei";
import type { CourseMarkSpec } from "@/contracts";
import { resolveCourseMarkPhysicsGeometry } from "@/domain";
import { ErrorBoundary } from "../ErrorBoundary";
import { resolveMarkModelUrl, type MarkModelUrl } from "./markAssets";

function MarkGlbVisual({ url }: { readonly url: MarkModelUrl }) {
  const { scene } = useGLTF(url, false, true);
  const cloned = useMemo(() => {
    const copy = scene.clone();
    copy.traverse((node) => {
      node.castShadow = true;
      node.receiveShadow = true;
    });
    return copy;
  }, [scene]);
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
        args={[geometry.radius * 0.7, geometry.radius, geometry.halfHeight * 2, 16]}
      />
      <meshStandardMaterial color={mark.color ?? "#f97316"} roughness={0.45} metalness={0.1} />
    </mesh>
  );
}

/**
 * Shared 3D course-mark visual (role-routed `.glb` asset with procedural hull/buoy fallback),
 * used by both wave-following `CourseMarks` and Rapier-driven `TetheredBuoyBody`.
 */
export function CourseMarkVisual({
  mark,
  url,
}: {
  readonly mark: CourseMarkSpec;
  readonly url?: MarkModelUrl;
}) {
  const resolvedUrl = url ?? resolveMarkModelUrl(mark.role);
  return (
    <ErrorBoundary fallback={<ProceduralCourseMarkFallback mark={mark} />}>
      <Suspense fallback={<ProceduralCourseMarkFallback mark={mark} />}>
        <MarkGlbVisual url={resolvedUrl} />
      </Suspense>
    </ErrorBoundary>
  );
}
