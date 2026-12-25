import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  CylinderGeometry,
  Matrix4,
  MeshBasicMaterial,
  Quaternion,
  Vector3,
  type InstancedMesh,
} from "three";
import type { GraphicsQuality } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { useDisposable } from "../useDisposable";

const BOX_HALF_XZ_M = 20;
const BOX_HEIGHT_M = 22;
const RAIN_FALL_SPEED_MPS = 17.5;
const UP = new Vector3(0, 1, 0);

export function rainCountForQuality(quality: GraphicsQuality): number {
  switch (quality) {
    case "low":
      return 320;
    case "medium":
      return 750;
    case "high":
      return 1400;
  }
}

function deterministicUnit(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

interface RainSystem {
  readonly count: number;
  readonly offsetsX: Float32Array;
  readonly offsetsY: Float32Array;
  readonly offsetsZ: Float32Array;
  readonly speeds: Float32Array;
  readonly lengths: Float32Array;
  readonly matrix: Matrix4;
  readonly pos: Vector3;
  readonly scale: Vector3;
  readonly quat: Quaternion;
  readonly velDir: Vector3;
}

function createRainSystem(count: number): RainSystem {
  const offsetsX = new Float32Array(count);
  const offsetsY = new Float32Array(count);
  const offsetsZ = new Float32Array(count);
  const speeds = new Float32Array(count);
  const lengths = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    offsetsX[i] = (deterministicUnit(i * 5 + 1) - 0.5) * BOX_HALF_XZ_M * 2;
    offsetsY[i] = deterministicUnit(i * 5 + 2) * BOX_HEIGHT_M;
    offsetsZ[i] = (deterministicUnit(i * 5 + 3) - 0.5) * BOX_HALF_XZ_M * 2;
    speeds[i] = RAIN_FALL_SPEED_MPS * (0.85 + 0.3 * deterministicUnit(i * 5 + 4));
    lengths[i] = 0.75 + 0.55 * deterministicUnit(i * 5 + 5);
  }
  return {
    count,
    offsetsX,
    offsetsY,
    offsetsZ,
    speeds,
    lengths,
    matrix: new Matrix4(),
    pos: new Vector3(),
    scale: new Vector3(1, 1, 1),
    quat: new Quaternion(),
    velDir: new Vector3(),
  };
}

function createRainAssets() {
  const geometry = new CylinderGeometry(0.008, 0.008, 1, 4, 1, true);
  const material = new MeshBasicMaterial({
    color: "#c8dae6",
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  return {
    geometry,
    material,
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

function wrapCoord(value: number, span: number): number {
  const half = span * 0.5;
  let v = value;
  while (v > half) v -= span;
  while (v < -half) v += span;
  return v;
}

function RainField({ count }: { readonly count: number }) {
  const meshRef = useRef<InstancedMesh>(null);
  const assets = useDisposable(createRainAssets);
  const systemRef = useRef<RainSystem | null>(null);

  useFrame((_, delta) => {
    const mesh = meshRef.current;
    if (!mesh) return;
    let sys = systemRef.current;
    if (!sys || sys.count !== count) {
      sys = createRainSystem(count);
      systemRef.current = sys;
    }

    const dt = Math.min(Math.max(delta, 0), 0.1);
    const frame = telemetryChannel.getLiveFrame();
    // Wind blows downwind along (-sin(dir), cos(dir)) from meteorological coming-from bearing.
    const windSpeed = Math.max(4, frame.trueWindSpeedMps);
    const windDriftX = -Math.sin(frame.trueWindDirRad) * windSpeed * 0.55;
    const windDriftZ = Math.cos(frame.trueWindDirRad) * windSpeed * 0.55;

    sys.velDir.set(windDriftX, -RAIN_FALL_SPEED_MPS, windDriftZ).normalize();
    sys.quat.setFromUnitVectors(UP, sys.velDir);

    const spanXZ = BOX_HALF_XZ_M * 2;
    for (let i = 0; i < count; i++) {
      let ox = sys.offsetsX[i]! + windDriftX * dt;
      let oy = sys.offsetsY[i]! - sys.speeds[i]! * dt;
      let oz = sys.offsetsZ[i]! + windDriftZ * dt;
      if (oy < 0) oy += BOX_HEIGHT_M;
      ox = wrapCoord(ox, spanXZ);
      oz = wrapCoord(oz, spanXZ);
      sys.offsetsX[i] = ox;
      sys.offsetsY[i] = oy;
      sys.offsetsZ[i] = oz;

      sys.pos.set(frame.x + ox, frame.y + oy, frame.z + oz);
      sys.scale.set(1, sys.lengths[i]!, 1);
      sys.matrix.compose(sys.pos, sys.quat, sys.scale);
      mesh.setMatrixAt(i, sys.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh
      ref={meshRef}
      name="WeatherRainInstanced"
      args={[assets.geometry, assets.material, count]}
      frustumCulled={false}
      renderOrder={5}
    />
  );
}

/** GPU-instanced wind-slanted rain streaks rendered exclusively in `squall` weather. */
export function WeatherRain() {
  const weather = useAppStore((state) => state.weatherPreset);
  const quality = useAppStore((state) => state.graphicsQuality);
  if (weather !== "squall") return null;
  return <RainField key={quality} count={rainCountForQuality(quality)} />;
}
