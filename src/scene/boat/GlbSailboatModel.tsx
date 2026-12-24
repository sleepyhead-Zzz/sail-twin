import { useMemo } from "react";
import { useGLTF } from "@react-three/drei";
import { Mesh, type BufferGeometry, type Material, type Object3D } from "three";
import { BOAT_NODE_NAMES } from "@/contracts";
import { useDisposable } from "../useDisposable";
import { ArticulatedRig } from "./ArticulatedRig";
import { createFinishes, groupHullByFinish } from "./glbMaterials";
import { createForestayGeometry } from "./hullGeometry";
import { GLB_FORESTAY_TOP, createGlbRig, type Point } from "./sailGeometry";

const MODEL_URL = "/models/sailboat.glb";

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

/** The model leaves wires out, so the jib's luff wire is drawn here. */
function Forestay({ foot }: { foot: Point }) {
  const wire = useDisposable(() => createForestayGeometry(foot, GLB_FORESTAY_TOP));
  return (
    <mesh geometry={wire}>
      <meshStandardMaterial color="#8d979e" metalness={0.6} roughness={0.4} />
    </mesh>
  );
}

export function GlbSailboatModel() {
  // No Draco or Meshopt: the file needs neither, and their decoders would come from a CDN.
  const { nodes } = useGLTF(MODEL_URL, false, false);
  const model = useMemo(() => readModel(nodes), [nodes]);
  const hull = useDisposable(() => groupHullByFinish(model.hull.geometry));
  const finishes = useDisposable(() => createFinishes(bakedMaterial(model.hull)));
  return (
    <ArticulatedRig
      layout={model.layout}
      hull={
        <>
          <Part source={model.hull} geometry={hull} material={finishes.hull} />
          <Part source={model.keel} material={finishes.gelcoat} />
        </>
      }
      rudder={<Part source={model.rudder} material={finishes.gelcoat} />}
      spars={
        <>
          <Part source={model.mast} material={finishes.carbon} />
          <Forestay foot={model.layout.forestayPivot} />
        </>
      }
      boom={<Part source={model.boom} material={finishes.carbon} />}
    />
  );
}
