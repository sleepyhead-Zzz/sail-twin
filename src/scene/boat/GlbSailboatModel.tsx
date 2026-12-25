import { useDeferredValue, useEffect, useMemo } from "react";
import { useGLTF } from "@react-three/drei";
import { Mesh, type Object3D } from "three";
import { BOAT_NODE_NAMES, type VesselProfileId } from "@/contracts";
import { VESSEL_PROFILE_IDS } from "@/domain";
import { useAppStore } from "@/store";
import { ArticulatedRig } from "./ArticulatedRig";
import { CockpitHelmWheel } from "./CockpitHelmWheel";
import { createGlbRig, type Point } from "./sailGeometry";
import { getVesselVisual, type VesselVisual } from "./vesselVisuals";

type Nodes = Readonly<Record<string, Object3D | undefined>>;

/** The other hulls are fetched once the first view has settled, so switching class is instant. */
const PREFETCH_DELAY_MS = 4000;

/** A renamed or missing node fails here, which triggers the lazy procedural hull fallback. */
function requireNode(nodes: Nodes, modelUrl: string, name: string): Object3D {
  const node = nodes[name];
  if (!node) throw new Error(`${modelUrl} has no node named ${name}`);
  return node;
}

/**
 * Copies one part with its own transform, which carries the scale of its quantized vertices.
 * Geometry and materials stay shared with the loader's cache.
 */
function clonePart(nodes: Nodes, modelUrl: string, name: string): Object3D {
  const part = requireNode(nodes, modelUrl, name).clone();
  let meshes = 0;
  part.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    meshes++;
    // The deck lies inside the outline that the hull already casts.
    node.castShadow = node.material.name !== "Deck";
    node.receiveShadow = true;
  });
  if (meshes === 0) throw new Error(`${name} in ${modelUrl} has no mesh`);
  return part;
}

function readModel(nodes: Nodes, { modelUrl, rig }: VesselVisual) {
  const anchor = (name: string): Point => requireNode(nodes, modelUrl, name).position.toArray();
  const part = (name: string) => clonePart(nodes, modelUrl, name);
  return {
    layout: createGlbRig(
      {
        rudderPivot: anchor(BOAT_NODE_NAMES.RudderPivot),
        mastGroup: anchor(BOAT_NODE_NAMES.MastGroup),
        boomPivot: anchor(BOAT_NODE_NAMES.BoomPivot),
        forestayPivot: anchor(BOAT_NODE_NAMES.ForestayPivot),
      },
      rig,
    ),
    hull: part(BOAT_NODE_NAMES.HullMesh),
    keel: part(BOAT_NODE_NAMES.KeelMesh),
    rudder: part(BOAT_NODE_NAMES.RudderBladeMesh),
    mast: part(BOAT_NODE_NAMES.MastMesh),
    boom: part(BOAT_NODE_NAMES.BoomMesh),
  };
}

function usePrefetchedFleet(shown: VesselProfileId): void {
  useEffect(() => {
    const timer = setTimeout(() => {
      for (const id of VESSEL_PROFILE_IDS) {
        if (id !== shown) useGLTF.preload(getVesselVisual(id).modelUrl, false, true);
      }
    }, PREFETCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [shown]);
}

export function GlbSailboatModel() {
  const selected = useAppStore((state) => state.vesselProfileId);
  // The current boat keeps sailing until the next hull has arrived.
  const vesselId = useDeferredValue(selected);
  const visual = getVesselVisual(vesselId);
  // Meshopt decodes with the module bundled in three-stdlib; Draco would need a CDN.
  const { nodes } = useGLTF(visual.modelUrl, false, true);
  const model = useMemo(() => readModel(nodes, visual), [nodes, visual]);
  usePrefetchedFleet(vesselId);

  return (
    <ArticulatedRig
      vesselId={vesselId}
      layout={model.layout}
      fittings={visual.fittings}
      scale={1}
      hull={
        <group name="GlbHull">
          <primitive object={model.hull} />
          <primitive object={model.keel} />
          {visual.fittings.wheels.length > 0 && (
            <CockpitHelmWheel
              wheels={visual.fittings.wheels}
              radiusM={visual.fittings.wheelRadiusM}
            />
          )}
        </group>
      }
      rudder={<primitive object={model.rudder} />}
      spars={<primitive object={model.mast} />}
      boom={<primitive object={model.boom} />}
    />
  );
}
