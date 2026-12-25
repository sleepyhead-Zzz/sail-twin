import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Object3D, Vector3, type Group } from "three";
import { telemetryChannel, useAppStore } from "@/store";
import { applyBoatPose } from "../boat/boatPose";
import { computeWindArrowTransforms } from "./wakeMath";

/** Just above the masthead, in BoatRoot space. */
const ANCHOR = new Vector3(0, 16.2, -0.6);
const HEAD_LENGTH_M = 0.75;

function createScratch() {
  return {
    boat: new Object3D(),
    arrows: { trueYawRad: 0, trueLengthM: 0, apparentYawRad: 0, apparentLengthM: 0 },
  };
}

/** Stretch the shaft with wind speed; the head only shrinks once the wind is nearly gone. */
function poseArrow(arrow: Group, yawRad: number, lengthM: number): void {
  const headScale = Math.min(1, lengthM / (2 * HEAD_LENGTH_M));
  arrow.visible = lengthM > 0.05;
  arrow.rotation.y = yawRad;
  arrow.children[0]!.scale.setScalar(headScale);
  const shaft = arrow.children[1]!;
  shaft.position.z = HEAD_LENGTH_M * headScale;
  shaft.scale.set(headScale, headScale, lengthM - HEAD_LENGTH_M * headScale);
}

/** Tip at the group's origin and tail along +Z, so it points along -Z like the boat. */
function Arrow({ color, y, ref }: { color: string; y: number; ref: React.Ref<Group> }) {
  const material = (
    <meshStandardMaterial
      color={color}
      emissive={color}
      emissiveIntensity={0.25}
      roughness={0.45}
    />
  );
  return (
    <group ref={ref} position-y={y}>
      <group>
        <mesh rotation-x={-Math.PI / 2} position-z={HEAD_LENGTH_M / 2}>
          <coneGeometry args={[0.24, HEAD_LENGTH_M, 24]} />
          {material}
        </mesh>
      </group>
      <group>
        <mesh rotation-x={Math.PI / 2} position-z={0.5}>
          <cylinderGeometry args={[0.075, 0.075, 1, 16]} />
          {material}
        </mesh>
      </group>
    </group>
  );
}

function WindArrows() {
  const anchorRef = useRef<Group>(null);
  const trueRef = useRef<Group>(null);
  const apparentRef = useRef<Group>(null);
  const scratchRef = useRef<ReturnType<typeof createScratch> | null>(null);

  useFrame(() => {
    const anchor = anchorRef.current;
    const trueArrow = trueRef.current;
    const apparentArrow = apparentRef.current;
    if (!anchor || !trueArrow || !apparentArrow) return;
    const frame = telemetryChannel.getLiveFrame();
    const { boat, arrows } = (scratchRef.current ??= createScratch());
    // Follow the heeling masthead, but keep the arrows level in the world frame.
    applyBoatPose(boat, frame);
    boat.updateMatrixWorld();
    boat.localToWorld(anchor.position.copy(ANCHOR));
    computeWindArrowTransforms(frame, arrows);
    poseArrow(trueArrow, arrows.trueYawRad, arrows.trueLengthM);
    poseArrow(apparentArrow, arrows.apparentYawRad, arrows.apparentLengthM);
  });

  return (
    <group ref={anchorRef}>
      <Arrow ref={trueRef} color="#f59e0b" y={0.3} />
      <Arrow ref={apparentRef} color="#38bdf8" y={-0.3} />
    </group>
  );
}

export function WindVectors() {
  const visible = useAppStore((state) => state.layers.windVectors);
  return visible ? <WindArrows /> : null;
}
