import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  ConeGeometry,
  CylinderGeometry,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  Vector3,
  type Group,
} from "three";
import type { Vec3 } from "@/contracts";
import { getVesselProfile } from "@/domain";
import { forceChannel, telemetryChannel, useAppStore } from "@/store";
import { applyBoatPose } from "../boat/boatPose";
import { useDisposable } from "../useDisposable";

/** Minimum physical force magnitude (N) required to render a force arrow; avoids dead-calm jitter/NaN. */
export const FORCE_VECTOR_MIN_NEWTONS = 50;
export const FORCE_VECTOR_MIN_LENGTH_M = 1.15;
export const FORCE_VECTOR_MAX_LENGTH_M = 6.8;

const HEAD_LENGTH_M = 0.72;
const LOG_SCALE_REF_N = 400;
const LOG_MAX_REF_N = 20000;
const LOG_MAX_DENOM = Math.log1p((LOG_MAX_REF_N - FORCE_VECTOR_MIN_NEWTONS) / LOG_SCALE_REF_N);

const UP = new Vector3(0, 1, 0);
const FLIP_AXIS = new Vector3(1, 0, 0);

/**
 * Smooth monotonic logarithmic length mapping from Newtons to metres.
 * Strictly returns `0` when force is below 50 N or non-finite (guaranteed NaN-safe in dead calm).
 */
export function computeForceArrowLengthM(forceNewtons: number): number {
  if (!Number.isFinite(forceNewtons) || forceNewtons < FORCE_VECTOR_MIN_NEWTONS) {
    return 0;
  }
  const norm =
    Math.log1p((forceNewtons - FORCE_VECTOR_MIN_NEWTONS) / LOG_SCALE_REF_N) / LOG_MAX_DENOM;
  const clamped = Math.min(1, Math.max(0, norm));
  return (
    FORCE_VECTOR_MIN_LENGTH_M + clamped * (FORCE_VECTOR_MAX_LENGTH_M - FORCE_VECTOR_MIN_LENGTH_M)
  );
}

/**
 * Orients and scales a 3D force arrow (local +Y axis from anchor to tip) in-place with zero allocations.
 * Hides the arrow and zeroes scale whenever magnitude < 50 N or input is non-finite.
 */
export function poseForceArrow(
  arrow: Group,
  forceWorld: Vec3,
  scratchDir: Vector3,
  scratchQuat: Quaternion,
): number {
  const fx = forceWorld.x;
  const fy = forceWorld.y;
  const fz = forceWorld.z;
  if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fz)) {
    arrow.visible = false;
    arrow.scale.set(0, 0, 0);
    return 0;
  }

  const mag = Math.hypot(fx, fy, fz);
  const lengthM = computeForceArrowLengthM(mag);
  if (lengthM <= 0 || mag < FORCE_VECTOR_MIN_NEWTONS) {
    arrow.visible = false;
    arrow.scale.set(0, 0, 0);
    return 0;
  }

  scratchDir.set(fx / mag, fy / mag, fz / mag);
  const dot = UP.dot(scratchDir);
  if (dot < -0.9999) {
    scratchQuat.setFromAxisAngle(FLIP_AXIS, Math.PI);
  } else {
    scratchQuat.setFromUnitVectors(UP, scratchDir);
  }

  arrow.visible = true;
  arrow.scale.set(1, 1, 1);
  arrow.quaternion.copy(scratchQuat);

  const headScale = Math.min(1, lengthM / (2 * HEAD_LENGTH_M));
  const headLen = HEAD_LENGTH_M * headScale;
  const shaftLen = Math.max(0.05, lengthM - headLen);

  const shaft = arrow.children[0];
  const head = arrow.children[1];
  if (shaft) {
    shaft.position.set(0, shaftLen * 0.5, 0);
    shaft.scale.set(headScale, shaftLen, headScale);
  }
  if (head) {
    head.position.set(0, shaftLen + headLen * 0.5, 0);
    head.scale.setScalar(headScale);
  }
  return lengthM;
}

function createArrowAssets() {
  const shaftGeom = new CylinderGeometry(0.085, 0.085, 1, 14);
  const headGeom = new ConeGeometry(0.24, HEAD_LENGTH_M, 18);
  const driveMat = new MeshStandardMaterial({
    color: "#22d3ee",
    emissive: "#06b6d4",
    emissiveIntensity: 0.85,
    roughness: 0.25,
    metalness: 0.1,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });
  const sideMat = new MeshStandardMaterial({
    color: "#fbbf24",
    emissive: "#f59e0b",
    emissiveIntensity: 0.85,
    roughness: 0.25,
    metalness: 0.1,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });
  const keelMat = new MeshStandardMaterial({
    color: "#34d399",
    emissive: "#10b981",
    emissiveIntensity: 0.85,
    roughness: 0.25,
    metalness: 0.1,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  return {
    shaftGeom,
    headGeom,
    driveMat,
    sideMat,
    keelMat,
    dispose() {
      shaftGeom.dispose();
      headGeom.dispose();
      driveMat.dispose();
      sideMat.dispose();
      keelMat.dispose();
    },
  };
}

function createForceVectorScratch() {
  return {
    boat: new Object3D(),
    sailCeLocal: new Vector3(),
    keelCeLocal: new Vector3(),
    dir: new Vector3(),
    quat: new Quaternion(),
  };
}

function ForceVectorsMesh() {
  const assets = useDisposable(createArrowAssets);
  const sailDriveRef = useRef<Group>(null);
  const sailSideRef = useRef<Group>(null);
  const keelSideRef = useRef<Group>(null);
  const scratchRef = useRef<ReturnType<typeof createForceVectorScratch> | null>(null);

  useFrame(() => {
    const driveArrow = sailDriveRef.current;
    const sideArrow = sailSideRef.current;
    const keelArrow = keelSideRef.current;
    if (!driveArrow || !sideArrow || !keelArrow) return;

    const snapshot = forceChannel.live;
    if (!snapshot.active) {
      driveArrow.visible = false;
      sideArrow.visible = false;
      keelArrow.visible = false;
      return;
    }

    const frame = telemetryChannel.getLiveFrame();
    const { vesselProfileId } = useAppStore.getState();
    const vessel = getVesselProfile(vesselProfileId);
    const { boat, sailCeLocal, keelCeLocal, dir, quat } = (scratchRef.current ??=
      createForceVectorScratch());

    applyBoatPose(boat, frame);
    boat.scale.setScalar(vessel.visualScale);
    boat.updateMatrixWorld();

    // Sail aerodynamic Center of Effort (midway between mainsail & jib CE) and submerged Keel CE.
    const sailCeZ = (vessel.mainCeZM + vessel.jibCeZM) * 0.5;
    sailCeLocal.set(0, vessel.sailCeHeightM * 0.72, sailCeZ);
    keelCeLocal.set(0, -vessel.dimensions.draftM * 0.42, -0.2);

    boat.localToWorld(driveArrow.position.copy(sailCeLocal));
    sideArrow.position.copy(driveArrow.position);
    boat.localToWorld(keelArrow.position.copy(keelCeLocal));

    poseForceArrow(driveArrow, snapshot.sailDriveWorld, dir, quat);
    poseForceArrow(sideArrow, snapshot.sailSideWorld, dir, quat);
    poseForceArrow(keelArrow, snapshot.keelSideWorld, dir, quat);
  });

  return (
    <group name="ForceVectors3DRoot">
      <group ref={sailDriveRef} name="ForceArrow-SailDrive" visible={false}>
        <mesh geometry={assets.shaftGeom} material={assets.driveMat} renderOrder={7} />
        <mesh geometry={assets.headGeom} material={assets.driveMat} renderOrder={7} />
      </group>
      <group ref={sailSideRef} name="ForceArrow-SailSide" visible={false}>
        <mesh geometry={assets.shaftGeom} material={assets.sideMat} renderOrder={7} />
        <mesh geometry={assets.headGeom} material={assets.sideMat} renderOrder={7} />
      </group>
      <group ref={keelSideRef} name="ForceArrow-KeelSide" visible={false}>
        <mesh geometry={assets.shaftGeom} material={assets.keelMat} renderOrder={7} />
        <mesh geometry={assets.headGeom} material={assets.keelMat} renderOrder={7} />
      </group>
    </group>
  );
}

/**
 * Renders 3 real-time physical force vectors from `forceChannel`:
 * - Cyan: Forward Sail Drive
 * - Amber: Aerodynamic Side/Heel Force
 * - Emerald: Underwater Keel Lateral Resistance
 */
export function ForceVectors3D() {
  const visible = useAppStore((state) => state.layers.forceVectors);
  return visible ? <ForceVectorsMesh /> : null;
}
