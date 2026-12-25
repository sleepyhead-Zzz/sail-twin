import { useEffect, useMemo, useRef } from "react";
import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import {
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  Mesh,
  MeshStandardMaterial,
  TorusGeometry,
  Vector3,
  type Group,
  type Material,
  type Object3D,
} from "three";
import { BOAT_NODE_NAMES } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { useDisposable } from "../useDisposable";
import { ArticulatedRig } from "./ArticulatedRig";
import { createFinishes, groupHullByFinish } from "./glbMaterials";
import { createForestayGeometry } from "./hullGeometry";
import { GLB_FORESTAY_TOP, createGlbRig, type Point } from "./sailGeometry";

const MODEL_URL = "/models/sailboat.glb";
const WHEEL_GEAR_RATIO = 2.8;
const SPOKE_ANGLES = [0, 1, 2, 3, 4, 5].map((i) => (i * Math.PI) / 3);

type Nodes = Readonly<Record<string, Object3D | undefined>>;

/** A renamed or missing node fails here, which puts the lofted boat back. */
function requireNode(nodes: Nodes, name: string): Object3D {
  const node = nodes[name];
  if (!node) throw new Error(`${MODEL_URL} has no node named ${name}`);
  return node;
}

function requireMesh(nodes: Nodes, name: string): Mesh {
  const node = requireNode(nodes, name);
  if (!(node instanceof Mesh)) throw new Error(`${name} in ${MODEL_URL} is not a mesh`);
  return node;
}

function bakedMaterial({ material }: Mesh): Material {
  if (Array.isArray(material)) throw new Error(`Expected one material in ${MODEL_URL}`);
  return material;
}

function readModel(nodes: Nodes) {
  const anchor = (name: string): Point => requireNode(nodes, name).position.toArray();
  return {
    layout: createGlbRig({
      rudderPivot: anchor(BOAT_NODE_NAMES.RudderPivot),
      mastGroup: anchor(BOAT_NODE_NAMES.MastGroup),
      boomPivot: anchor(BOAT_NODE_NAMES.BoomPivot),
      forestayPivot: anchor(BOAT_NODE_NAMES.ForestayPivot),
    }),
    hull: requireMesh(nodes, BOAT_NODE_NAMES.HullMesh),
    keel: requireMesh(nodes, BOAT_NODE_NAMES.KeelMesh),
    rudder: requireMesh(nodes, "RudderBladeMesh"),
    mast: requireMesh(nodes, "MastMesh"),
    boom: requireMesh(nodes, "BoomMesh"),
  };
}

function Part({
  source,
  geometry = source.geometry,
  material,
}: {
  source: Mesh;
  geometry?: BufferGeometry;
  material: Material | Material[];
}) {
  return (
    <mesh name={source.name} geometry={geometry} material={material} castShadow receiveShadow />
  );
}

/** Builds a thin cylindrical wire between two 3D points in MastGroup / BoatRoot space. */
function createWireCylinder(from: Point, to: Point, radius = 0.011): BufferGeometry {
  const a = new Vector3(...from);
  const b = new Vector3(...to);
  const dir = b.clone().sub(a);
  const len = Math.max(0.01, dir.length());
  const geom = new CylinderGeometry(radius, radius, len, 5, 1, true);
  geom.translate(0, len * 0.5, 0);
  const pos = geom.getAttribute("position") as BufferAttribute;
  const up = new Vector3(0, 1, 0);
  const quat = new Vector3().copy(dir).normalize();
  const v = new Vector3();
  // Rotate cylinder +Y onto dir and shift to `a`.
  const axis = new Vector3().crossVectors(up, quat);
  const angle = Math.acos(Math.max(-1, Math.min(1, up.dot(quat))));
  if (axis.lengthSq() > 1e-8) {
    axis.normalize();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyAxisAngle(axis, angle).add(a);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
  } else {
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).add(a);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  return geom;
}

function createStandingAndRunningRigging(forestayFoot: Point) {
  const forestay = createForestayGeometry(forestayFoot, GLB_FORESTAY_TOP);
  const mastTop: Point = [0, 12.6, 0.08];
  const spreaderY = 6.9;
  const shroudPortUpper = createWireCylinder([-1.62, -0.1, 0.35], mastTop, 0.011);
  const shroudStbdUpper = createWireCylinder([1.62, -0.1, 0.35], mastTop, 0.011);
  const shroudPortLower = createWireCylinder([-1.62, -0.1, 0.45], [0, spreaderY, 0.06], 0.009);
  const shroudStbdLower = createWireCylinder([1.62, -0.1, 0.45], [0, spreaderY, 0.06], 0.009);
  const spreaderPort = createWireCylinder(
    [0, spreaderY, 0.05],
    [-1.05, spreaderY - 0.12, 0.16],
    0.022,
  );
  const spreaderStbd = createWireCylinder(
    [0, spreaderY, 0.05],
    [1.05, spreaderY - 0.12, 0.16],
    0.022,
  );
  const backstay = createWireCylinder([0, -0.1, 5.75], mastTop, 0.01);
  const jibSheetPort = createWireCylinder([-1.35, -0.1, 1.4], [-0.45, 0.35, -0.6], 0.011);
  const jibSheetStbd = createWireCylinder([1.35, -0.1, 1.4], [0.45, 0.35, -0.6], 0.011);
  const wireMat = new MeshStandardMaterial({ color: "#8d979e", metalness: 0.65, roughness: 0.38 });
  const sheetMat = new MeshStandardMaterial({ color: "#d8dee4", metalness: 0.05, roughness: 0.82 });

  const wireGeoms = [
    forestay,
    shroudPortUpper,
    shroudStbdUpper,
    shroudPortLower,
    shroudStbdLower,
    spreaderPort,
    spreaderStbd,
    backstay,
  ];
  const sheetGeoms = [jibSheetPort, jibSheetStbd];
  return {
    wireGeoms,
    sheetGeoms,
    wireMat,
    sheetMat,
    dispose() {
      for (const g of wireGeoms) g.dispose();
      for (const g of sheetGeoms) g.dispose();
      wireMat.dispose();
      sheetMat.dispose();
    },
  };
}

function createMainsheetRig() {
  const line = createWireCylinder([0, 0.05, 3.6], [0, -1.15, 3.3], 0.013);
  const mat = new MeshStandardMaterial({ color: "#e2e8f0", roughness: 0.85, metalness: 0.05 });
  return {
    line,
    mat,
    dispose() {
      line.dispose();
      mat.dispose();
    },
  };
}

function createHelmWheelAssets() {
  const rim = new TorusGeometry(0.46, 0.022, 10, 28);
  const hub = new CylinderGeometry(0.055, 0.06, 0.12, 12);
  hub.rotateX(Math.PI / 2);
  const spoke = new CylinderGeometry(0.012, 0.014, 0.44, 6);
  spoke.translate(0, 0.22, 0);
  const pedestal = new CylinderGeometry(0.08, 0.11, 0.72, 12);
  const stainless = new MeshStandardMaterial({
    color: "#d4dce2",
    metalness: 0.88,
    roughness: 0.24,
  });
  const grip = new MeshStandardMaterial({
    color: "#1e293b",
    metalness: 0.12,
    roughness: 0.72,
  });
  const all = [rim, hub, spoke, pedestal, stainless, grip];
  return {
    rim,
    hub,
    spoke,
    pedestal,
    stainless,
    grip,
    dispose() {
      for (const item of all) item.dispose();
    },
  };
}

/** Animated 6-spoke helm wheel in the cockpit rotating proportionally with live `rudderAngleRad`. */
export function CockpitHelmWheel({ position }: { readonly position: Point }) {
  const wheelRef = useRef<Group>(null);
  const assets = useDisposable(createHelmWheelAssets);

  useFrame(() => {
    const wheel = wheelRef.current;
    if (!wheel) return;
    wheel.rotation.z = -telemetryChannel.getLiveFrame().rudderAngleRad * WHEEL_GEAR_RATIO;
  });

  return (
    <group name="CockpitHelmWheel" position={[...position]}>
      <mesh
        position={[0, -0.36, 0.08]}
        geometry={assets.pedestal}
        material={assets.grip}
        castShadow
      />
      <group ref={wheelRef}>
        <mesh geometry={assets.rim} material={assets.stainless} castShadow />
        <mesh geometry={assets.hub} material={assets.grip} />
        {SPOKE_ANGLES.map((angle, idx) => (
          <mesh
            key={idx}
            rotation={[0, 0, angle]}
            geometry={assets.spoke}
            material={assets.stainless}
          />
        ))}
      </group>
    </group>
  );
}

/** Standing & running rigging wires (forestay, port/starboard shrouds, spreaders, backstay, jib sheets). */
function CompleteStandingRigging({ foot }: { readonly foot: Point }) {
  const rig = useDisposable(() => createStandingAndRunningRigging(foot), [foot]);
  return (
    <group name="GlbStandingRigging">
      {rig.wireGeoms.map((geom, idx) => (
        <mesh key={idx} geometry={geom} material={rig.wireMat} />
      ))}
      {rig.sheetGeoms.map((geom, idx) => (
        <mesh key={idx} geometry={geom} material={rig.sheetMat} />
      ))}
    </group>
  );
}

function MainsheetLine() {
  const sheet = useDisposable(createMainsheetRig);
  return <mesh geometry={sheet.line} material={sheet.mat} />;
}

export function GlbSailboatModel() {
  // No Draco or Meshopt: the file needs neither, and their decoders would come from a CDN.
  const { nodes } = useGLTF(MODEL_URL, false, false);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const model = useMemo(() => readModel(nodes), [nodes]);
  const hull = useDisposable(() => groupHullByFinish(model.hull.geometry));
  const finishes = useDisposable(() => createFinishes(bakedMaterial(model.hull)));

  useEffect(() => {
    finishes.applyLivery(vesselProfileId);
  }, [finishes, vesselProfileId]);

  return (
    <ArticulatedRig
      layout={model.layout}
      hull={
        <>
          <Part source={model.hull} geometry={hull} material={finishes.hull} />
          <Part source={model.keel} material={finishes.gelcoat} />
          <CockpitHelmWheel position={[0, 1.38, 3.35]} />
        </>
      }
      rudder={<Part source={model.rudder} material={finishes.gelcoat} />}
      spars={
        <>
          <Part source={model.mast} material={finishes.carbon} />
          <CompleteStandingRigging foot={model.layout.forestayPivot} />
        </>
      }
      boom={
        <>
          <Part source={model.boom} material={finishes.carbon} />
          <MainsheetLine />
        </>
      }
    />
  );
}
