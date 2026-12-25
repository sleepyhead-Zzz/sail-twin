import { Suspense, useEffect } from "react";
import { BOAT_NODE_NAMES } from "@/contracts";
import { useAppStore } from "@/store";
import { ErrorBoundary } from "../ErrorBoundary";
import { useDisposable } from "../useDisposable";
import { ArticulatedRig } from "./ArticulatedRig";
import { CockpitHelmWheel, GlbSailboatModel } from "./GlbSailboatModel";
import { getVesselLivery } from "./glbMaterials";
import {
  createBoomGeometry,
  createCoachroofGeometry,
  createCockpitGeometry,
  createDeckGeometry,
  createGlazingGeometry,
  createHullGeometry,
  createKeelGeometry,
  createMastGeometry,
  createRudderGeometry,
  createStainlessGeometry,
  createStandingRiggingGeometry,
  createToeRailGeometry,
} from "./hullGeometry";
import { PROCEDURAL_RIG } from "./sailGeometry";
import { createTeakTexture } from "./surfaceTextures";

function Hull() {
  const hull = useDisposable(createHullGeometry);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const livery = getVesselLivery(vesselProfileId);
  return (
    <mesh name={BOAT_NODE_NAMES.HullMesh} geometry={hull} castShadow receiveShadow>
      <meshStandardMaterial attach="material-0" color={livery.proceduralBottom} roughness={0.75} />
      <meshPhysicalMaterial
        attach="material-1"
        color={livery.proceduralBootstripe}
        roughness={0.25}
        clearcoat={1}
        clearcoatRoughness={0.08}
      />
      <meshPhysicalMaterial
        attach="material-2"
        color={livery.proceduralHull}
        roughness={0.3}
        clearcoat={1}
        clearcoatRoughness={0.06}
      />
    </mesh>
  );
}

function DeckAndFittings() {
  const deck = useDisposable(createDeckGeometry);
  const cockpit = useDisposable(createCockpitGeometry);
  const coachroof = useDisposable(createCoachroofGeometry);
  const glazing = useDisposable(createGlazingGeometry);
  const toeRail = useDisposable(createToeRailGeometry);
  const stainless = useDisposable(createStainlessGeometry);
  const teak = useDisposable(createTeakTexture);
  return (
    <group name={BOAT_NODE_NAMES.DeckAndFittings}>
      <mesh geometry={deck} castShadow receiveShadow>
        <meshStandardMaterial color="#cfd3d0" roughness={0.92} />
      </mesh>
      <mesh geometry={cockpit} receiveShadow>
        <meshStandardMaterial attach="material-0" map={teak} roughness={0.8} />
        <meshStandardMaterial attach="material-1" color="#e9ebe8" roughness={0.5} />
      </mesh>
      <mesh geometry={coachroof} castShadow receiveShadow>
        <meshPhysicalMaterial color="#f0f2f0" roughness={0.38} clearcoat={0.6} />
      </mesh>
      <mesh geometry={glazing} receiveShadow>
        <meshPhysicalMaterial color="#0b141c" roughness={0.12} clearcoat={1} />
      </mesh>
      <mesh geometry={toeRail} castShadow>
        <meshStandardMaterial color="#8a5a34" roughness={0.65} />
      </mesh>
      <mesh geometry={stainless} castShadow>
        <meshStandardMaterial color="#d4dade" metalness={0.85} roughness={0.25} />
      </mesh>
    </group>
  );
}

function Keel() {
  const keel = useDisposable(createKeelGeometry);
  return (
    <mesh name={BOAT_NODE_NAMES.KeelMesh} geometry={keel}>
      <meshStandardMaterial color="#26333b" roughness={0.6} metalness={0.2} />
    </mesh>
  );
}

function RudderBlade() {
  const rudder = useDisposable(createRudderGeometry);
  return (
    <mesh geometry={rudder}>
      <meshStandardMaterial color="#1d3a4d" roughness={0.6} />
    </mesh>
  );
}

function Spars() {
  const mast = useDisposable(createMastGeometry);
  const rigging = useDisposable(createStandingRiggingGeometry);
  return (
    <>
      <mesh geometry={mast} castShadow>
        <meshStandardMaterial color="#c9ced2" metalness={0.7} roughness={0.38} />
      </mesh>
      <mesh geometry={rigging}>
        <meshStandardMaterial color="#8d979e" metalness={0.6} roughness={0.4} />
      </mesh>
    </>
  );
}

function Boom() {
  const boom = useDisposable(createBoomGeometry);
  return (
    <mesh geometry={boom} castShadow>
      <meshStandardMaterial color="#c9ced2" metalness={0.7} roughness={0.38} />
    </mesh>
  );
}

function ProceduralSailboatModel() {
  return (
    <ArticulatedRig
      layout={PROCEDURAL_RIG}
      hull={
        <>
          <Hull />
          <DeckAndFittings />
          <Keel />
          <CockpitHelmWheel position={[0, 1.38, 3.35]} />
        </>
      }
      rudder={<RudderBlade />}
      spars={<Spars />}
      boom={<Boom />}
    />
  );
}

function SceneReadyReporter() {
  useEffect(() => {
    useAppStore.getState().setSceneReady(true);
  }, []);
  return null;
}

/** The lofted boat sails until the .glb arrives, and for good if it never does. */
export function SailboatRig() {
  return (
    <ErrorBoundary
      fallback={
        <>
          <ProceduralSailboatModel />
          <SceneReadyReporter />
        </>
      }
    >
      <Suspense fallback={<ProceduralSailboatModel />}>
        <GlbSailboatModel />
        <SceneReadyReporter />
      </Suspense>
    </ErrorBoundary>
  );
}
