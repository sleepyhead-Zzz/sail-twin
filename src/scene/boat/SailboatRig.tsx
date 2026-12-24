import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { DoubleSide, Quaternion, type DataTexture, type Group, type Mesh } from "three";
import { BOAT_NODE_NAMES, BOAT_RIG_DIMENSIONS } from "@/contracts";
import { createAttitudeConverter } from "@/domain";
import { telemetryChannel } from "@/store";
import { useDisposable } from "../useDisposable";
import {
  FORESTAY_AXIS,
  FORESTAY_PIVOT_POSITION,
  createBoomGeometry,
  createCoachroofGeometry,
  createCockpitGeometry,
  createDeckGeometry,
  createGlazingGeometry,
  createHullGeometry,
  createJibSailGeometry,
  createKeelGeometry,
  createMainSailGeometry,
  createMastGeometry,
  createRudderGeometry,
  createStainlessGeometry,
  createStandingRiggingGeometry,
  createToeRailGeometry,
} from "./hullGeometry";
import { createSailClothTexture, createTeakTexture } from "./surfaceTextures";

const { rudderAxisZ, mastBaseZ, boomHeightM } = BOAT_RIG_DIMENSIONS;

const attitude = createAttitudeConverter();
const createMainCloth = () => createSailClothTexture([0.2, 0.4, 0.6, 0.8]);
const createJibCloth = () => createSailClothTexture([]);

const FULL_CAMBER_RAD = 0.12;
const MIN_CAMBER = 0.06;

/** Mirror a sail's +X belly to leeward, easing through the tack but never fully flat. */
function leewardCamber(sailAngleRad: number): number {
  const camber = Math.min(1, Math.max(MIN_CAMBER, Math.abs(sailAngleRad) / FULL_CAMBER_RAD));
  return sailAngleRad < 0 ? -camber : camber;
}

function Hull() {
  const hull = useDisposable(createHullGeometry);
  return (
    <mesh name={BOAT_NODE_NAMES.HullMesh} geometry={hull} castShadow receiveShadow>
      <meshStandardMaterial attach="material-0" color="#1d3a4d" roughness={0.75} />
      <meshPhysicalMaterial
        attach="material-1"
        color="#b3262e"
        roughness={0.25}
        clearcoat={1}
        clearcoatRoughness={0.08}
      />
      <meshPhysicalMaterial
        attach="material-2"
        color="#f3f5f4"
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

/** A little emission stands in for sunlight filtering through the cloth. */
function SailCloth({ map }: { map: DataTexture }) {
  return (
    <meshStandardMaterial
      map={map}
      emissiveMap={map}
      emissive="#fff0d8"
      emissiveIntensity={0.16}
      roughness={0.85}
      side={DoubleSide}
    />
  );
}

/** Every named node keeps its local axes and anchor, so a Slice 3 .glb can replace the meshes. */
export function SailboatRig() {
  const boatRootRef = useRef<Group>(null);
  const rudderPivotRef = useRef<Group>(null);
  const boomPivotRef = useRef<Group>(null);
  const forestayPivotRef = useRef<Group>(null);
  const mainSailRef = useRef<Mesh>(null);
  const jibSailRef = useRef<Mesh>(null);
  const undoPivotRef = useRef(new Quaternion());

  const boom = useDisposable(createBoomGeometry);
  const mainSail = useDisposable(createMainSailGeometry);
  const jibSail = useDisposable(createJibSailGeometry);
  const mainCloth = useDisposable(createMainCloth);
  const jibCloth = useDisposable(createJibCloth);

  useFrame(() => {
    const boatRoot = boatRootRef.current;
    const rudderPivot = rudderPivotRef.current;
    const boomPivot = boomPivotRef.current;
    const forestayPivot = forestayPivotRef.current;
    const main = mainSailRef.current;
    const jib = jibSailRef.current;
    if (!boatRoot || !rudderPivot || !boomPivot || !forestayPivot || !main || !jib) return;

    const frame = telemetryChannel.getLiveFrame();
    const euler = attitude.toEulerYXZ(frame);
    boatRoot.position.set(frame.x, frame.y, frame.z);
    boatRoot.rotation.set(euler.x, euler.y, euler.z, "YXZ");
    rudderPivot.rotation.y = frame.rudderAngleRad;
    boomPivot.rotation.y = frame.mainSailAngleRad;
    forestayPivot.rotation.y = frame.jibSailAngleRad;

    main.scale.x = leewardCamber(frame.mainSailAngleRad);
    jib.scale.x = leewardCamber(frame.jibSailAngleRad);
    // The pivot turns about vertical but the forestay is raked. Swap that turn for the same turn
    // about the stay, or the luff would swing metres away from its wire.
    jib.quaternion
      .setFromAxisAngle(FORESTAY_AXIS, frame.jibSailAngleRad)
      .premultiply(undoPivotRef.current.copy(forestayPivot.quaternion).invert());
  });

  return (
    <group ref={boatRootRef} name={BOAT_NODE_NAMES.BoatRoot}>
      <group name={BOAT_NODE_NAMES.HullSlot}>
        <Hull />
        <DeckAndFittings />
        <Keel />
      </group>
      <group ref={rudderPivotRef} name={BOAT_NODE_NAMES.RudderPivot} position={[0, 0, rudderAxisZ]}>
        <RudderBlade />
      </group>
      <group name={BOAT_NODE_NAMES.MastGroup} position={[0, 0, mastBaseZ]}>
        <Spars />
        <group ref={boomPivotRef} name={BOAT_NODE_NAMES.BoomPivot} position={[0, boomHeightM, 0]}>
          <mesh geometry={boom} castShadow>
            <meshStandardMaterial color="#c9ced2" metalness={0.7} roughness={0.38} />
          </mesh>
          <mesh
            ref={mainSailRef}
            name={BOAT_NODE_NAMES.MainSailMesh}
            geometry={mainSail}
            castShadow
            receiveShadow
          >
            <SailCloth map={mainCloth} />
          </mesh>
        </group>
      </group>
      <group
        ref={forestayPivotRef}
        name={BOAT_NODE_NAMES.ForestayPivot}
        position={FORESTAY_PIVOT_POSITION}
      >
        <mesh
          ref={jibSailRef}
          name={BOAT_NODE_NAMES.JibSailMesh}
          geometry={jibSail}
          castShadow
          receiveShadow
        >
          <SailCloth map={jibCloth} />
        </mesh>
      </group>
    </group>
  );
}
