import { useEffect, useMemo, useRef } from "react";
import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type Group,
  type Material,
  type Object3D,
} from "three";
import { BOAT_NODE_NAMES, type VesselProfileId } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { getWeatherAtmosphere } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";
import { ArticulatedRig } from "./ArticulatedRig";
import { createFinishes, groupHullByFinish } from "./glbMaterials";
import { createForestayGeometry } from "./hullGeometry";
import { createCompassCardTexture } from "./sailCanvasTextures";
import { GLB_FORESTAY_TOP, createGlbRig, type Point } from "./sailGeometry";

/**
 * Zero-404 per-vessel 3D model routing table.
 * All classes currently share the calibrated 11m sloop hull (`/models/sailboat.glb`) differentiated
 * by scale, livery, carbon/Dacron sailcloth, draft stripes, and sail numbers.
 * Once an optional dedicated external hull (see `docs/external-3d-assets-handoff.md`) is dropped
 * into `public/models/`, swap its single entry here with zero changes elsewhere.
 */
export const VESSEL_MODEL_URLS: Readonly<Record<VesselProfileId, string>> = {
  "trainer-7m": "/models/sailboat.glb",
  "racer-11m": "/models/sailboat.glb",
  "cruiser-13m": "/models/sailboat.glb",
};

const WHEEL_GEAR_RATIO = 2.8;
const SPOKE_ANGLES = [0, 1, 2, 3, 4, 5].map((i) => (i * Math.PI) / 3);
const WINCH_SIDES = [-1, 1] as const;

type Nodes = Readonly<Record<string, Object3D | undefined>>;

/** A renamed or missing node fails here, which puts the lofted boat back. */
function requireNode(nodes: Nodes, modelUrl: string, name: string): Object3D {
  const node = nodes[name];
  if (!node) throw new Error(`${modelUrl} has no node named ${name}`);
  return node;
}

function requireMesh(nodes: Nodes, modelUrl: string, name: string): Mesh {
  const node = requireNode(nodes, modelUrl, name);
  if (!(node instanceof Mesh)) throw new Error(`${name} in ${modelUrl} is not a mesh`);
  return node;
}

function bakedMaterial({ material }: Mesh, modelUrl: string): Material {
  if (Array.isArray(material)) throw new Error(`Expected one material in ${modelUrl}`);
  return material;
}

function readModel(nodes: Nodes, modelUrl: string) {
  const anchor = (name: string): Point => requireNode(nodes, modelUrl, name).position.toArray();
  return {
    layout: createGlbRig({
      rudderPivot: anchor(BOAT_NODE_NAMES.RudderPivot),
      mastGroup: anchor(BOAT_NODE_NAMES.MastGroup),
      boomPivot: anchor(BOAT_NODE_NAMES.BoomPivot),
      forestayPivot: anchor(BOAT_NODE_NAMES.ForestayPivot),
    }),
    hull: requireMesh(nodes, modelUrl, BOAT_NODE_NAMES.HullMesh),
    keel: requireMesh(nodes, modelUrl, BOAT_NODE_NAMES.KeelMesh),
    rudder: requireMesh(nodes, modelUrl, BOAT_NODE_NAMES.RudderBladeMesh),
    mast: requireMesh(nodes, modelUrl, BOAT_NODE_NAMES.MastMesh),
    boom: requireMesh(nodes, modelUrl, BOAT_NODE_NAMES.BoomMesh),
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

function createHelmAndCockpitAssets() {
  // Wheel with leather-wrapped grip & 12-o'clock King Spoke marker
  const rim = new TorusGeometry(0.46, 0.024, 12, 32);
  const kingSpokeBand = new CylinderGeometry(0.028, 0.028, 0.055, 10);
  kingSpokeBand.rotateZ(Math.PI / 2);
  const hub = new CylinderGeometry(0.055, 0.064, 0.13, 14);
  hub.rotateX(Math.PI / 2);
  const spoke = new CylinderGeometry(0.012, 0.014, 0.44, 6);
  spoke.translate(0, 0.22, 0);

  // Pedestal, grab guard rail & binnacle magnetic compass assembly
  const pedestal = new CylinderGeometry(0.088, 0.115, 0.74, 14);
  const binnacleCollar = new CylinderGeometry(0.112, 0.105, 0.09, 16);
  const binnacleDome = new SphereGeometry(0.095, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55);
  const compassCard = new CircleGeometry(0.082, 24);
  compassCard.rotateX(-Math.PI / 2);
  const lubberLine = new BoxGeometry(0.008, 0.01, 0.045);
  const guardRail = new TorusGeometry(0.16, 0.014, 8, 18, Math.PI);
  const guardLeg = new CylinderGeometry(0.014, 0.014, 0.34, 8);
  const instrumentPod = new BoxGeometry(0.24, 0.1, 0.06);
  const instrumentScreen = new BoxGeometry(0.2, 0.068, 0.006);

  // Self-tailing two-speed stainless winches (fluted drum + base + stripper jaw + coiled sheet)
  const winchBase = new CylinderGeometry(0.095, 0.108, 0.036, 16);
  const winchDrum = new CylinderGeometry(0.068, 0.078, 0.14, 16);
  const winchCrown = new CylinderGeometry(0.086, 0.072, 0.032, 16);
  const winchLineWrap = new TorusGeometry(0.076, 0.01, 6, 18);
  winchLineWrap.rotateX(Math.PI / 2);

  const compassTexture = createCompassCardTexture();

  const stainless = new MeshStandardMaterial({
    color: "#d8e0e6",
    metalness: 0.9,
    roughness: 0.22,
  });
  const brushedSteel = new MeshStandardMaterial({
    color: "#b8c4ce",
    metalness: 0.86,
    roughness: 0.32,
  });
  const leatherGrip = new MeshStandardMaterial({
    color: "#222933",
    metalness: 0.08,
    roughness: 0.78,
  });
  const kingSpokeMat = new MeshStandardMaterial({
    color: "#dc2626",
    metalness: 0.15,
    roughness: 0.45,
  });
  const pedestalMat = new MeshStandardMaterial({
    color: "#1a222d",
    metalness: 0.18,
    roughness: 0.65,
  });
  const compassCardMat = new MeshStandardMaterial({
    map: compassTexture,
    emissive: new Color("#ffae52"),
    emissiveMap: compassTexture,
    emissiveIntensity: 0.08,
    roughness: 0.4,
    metalness: 0.05,
  });
  const domeGlassMat = new MeshPhysicalMaterial({
    color: "#d8ecff",
    roughness: 0.06,
    metalness: 0.05,
    transparent: true,
    opacity: 0.3,
    clearcoat: 1,
    depthWrite: false,
  });
  const screenMat = new MeshStandardMaterial({
    color: "#091824",
    emissive: new Color("#22d3ee"),
    emissiveIntensity: 0.35,
    roughness: 0.18,
  });
  const lineWrapMat = new MeshStandardMaterial({
    color: "#e2e8f0",
    roughness: 0.85,
    metalness: 0.04,
  });

  const all = [
    rim,
    kingSpokeBand,
    hub,
    spoke,
    pedestal,
    binnacleCollar,
    binnacleDome,
    compassCard,
    lubberLine,
    guardRail,
    guardLeg,
    instrumentPod,
    instrumentScreen,
    winchBase,
    winchDrum,
    winchCrown,
    winchLineWrap,
    compassTexture,
    stainless,
    brushedSteel,
    leatherGrip,
    kingSpokeMat,
    pedestalMat,
    compassCardMat,
    domeGlassMat,
    screenMat,
    lineWrapMat,
  ];
  return {
    rim,
    kingSpokeBand,
    hub,
    spoke,
    pedestal,
    binnacleCollar,
    binnacleDome,
    compassCard,
    lubberLine,
    guardRail,
    guardLeg,
    instrumentPod,
    instrumentScreen,
    winchBase,
    winchDrum,
    winchCrown,
    winchLineWrap,
    stainless,
    brushedSteel,
    leatherGrip,
    kingSpokeMat,
    pedestalMat,
    compassCardMat,
    domeGlassMat,
    screenMat,
    lineWrapMat,
    syncNightGlow(nightBoost: number) {
      compassCardMat.emissiveIntensity = 0.08 + 1.35 * nightBoost;
      screenMat.emissiveIntensity = 0.28 + 0.75 * nightBoost;
    },
    dispose() {
      for (const item of all) item.dispose();
    },
  };
}

/**
 * Animated 6-spoke leather-wrapped helm wheel with King Spoke marker, pedestal binnacle
 * magnetic compass (live-rotating compass card with night amber glow), instrument pod,
 * and port/starboard cockpit self-tailing winches.
 */
export function CockpitHelmWheel({ position }: { readonly position: Point }) {
  const wheelRef = useRef<Group>(null);
  const compassCardRef = useRef<Mesh>(null);
  const assets = useDisposable(createHelmAndCockpitAssets);

  useFrame(() => {
    const frame = telemetryChannel.getLiveFrame();
    const wheel = wheelRef.current;
    if (wheel) {
      wheel.rotation.z = -frame.rudderAngleRad * WHEEL_GEAR_RATIO;
    }
    const card = compassCardRef.current;
    if (card) {
      // Compass card holds magnetic North while vessel turns clockwise by headingRad.
      card.rotation.y = frame.headingRad;
    }
    const nightBoost = getWeatherAtmosphere(useAppStore.getState().weatherPreset).navLightStrength;
    assets.syncNightGlow(nightBoost);
  });

  return (
    <group name="CockpitHelmStation">
      <group name="CockpitHelmWheel" position={[...position]}>
        {/* Pedestal column */}
        <mesh
          position={[0, -0.34, -0.1]}
          geometry={assets.pedestal}
          material={assets.pedestalMat}
          castShadow
        />
        {/* Binnacle magnetic compass assembly atop pedestal */}
        <group name="CockpitBinnacleCompass" position={[0, 0.06, -0.1]}>
          <mesh geometry={assets.binnacleCollar} material={assets.pedestalMat} castShadow />
          <mesh
            ref={compassCardRef}
            position={[0, 0.048, 0]}
            geometry={assets.compassCard}
            material={assets.compassCardMat}
          />
          <mesh
            position={[0, 0.055, -0.075]}
            geometry={assets.lubberLine}
            material={assets.kingSpokeMat}
          />
          <mesh
            position={[0, 0.045, 0]}
            geometry={assets.binnacleDome}
            material={assets.domeGlassMat}
          />
        </group>

        {/* Stainless pedestal grab guard & angled cockpit instrument pod */}
        <group position={[0, 0.08, -0.22]}>
          <mesh
            position={[0, 0.16, 0]}
            geometry={assets.guardRail}
            material={assets.stainless}
            castShadow
          />
          <mesh
            position={[-0.16, -0.01, 0]}
            geometry={assets.guardLeg}
            material={assets.stainless}
          />
          <mesh
            position={[0.16, -0.01, 0]}
            geometry={assets.guardLeg}
            material={assets.stainless}
          />
          <group position={[0, 0.18, 0.01]} rotation={[-0.45, 0, 0]}>
            <mesh geometry={assets.instrumentPod} material={assets.pedestalMat} castShadow />
            <mesh
              position={[0, 0, 0.031]}
              geometry={assets.instrumentScreen}
              material={assets.screenMat}
            />
          </group>
        </group>

        {/* Leather-wrapped 6-spoke helm wheel with 12-o'clock King Spoke marker */}
        <group ref={wheelRef}>
          <mesh geometry={assets.rim} material={assets.leatherGrip} castShadow />
          <mesh
            position={[0, 0.46, 0]}
            geometry={assets.kingSpokeBand}
            material={assets.kingSpokeMat}
          />
          <mesh geometry={assets.hub} material={assets.pedestalMat} />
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

      {/* Port & starboard coaming-mounted stainless self-tailing winches */}
      {WINCH_SIDES.map((side) => (
        <group
          key={side}
          name={side < 0 ? "CockpitWinchPort" : "CockpitWinchStarboard"}
          position={[side * 1.16, 1.06, 2.48]}
        >
          <mesh geometry={assets.winchBase} material={assets.pedestalMat} castShadow />
          <mesh
            position={[0, 0.085, 0]}
            geometry={assets.winchDrum}
            material={assets.brushedSteel}
            castShadow
          />
          <mesh
            position={[0, 0.165, 0]}
            geometry={assets.winchCrown}
            material={assets.stainless}
            castShadow
          />
          <mesh
            position={[0, 0.06, 0]}
            geometry={assets.winchLineWrap}
            material={assets.lineWrapMat}
          />
          <mesh
            position={[0, 0.082, 0]}
            geometry={assets.winchLineWrap}
            material={assets.lineWrapMat}
          />
          <mesh
            position={[0, 0.104, 0]}
            geometry={assets.winchLineWrap}
            material={assets.lineWrapMat}
          />
        </group>
      ))}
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
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const modelUrl = VESSEL_MODEL_URLS[vesselProfileId];
  // No Draco or Meshopt: the file needs neither, and their decoders would come from a CDN.
  const { nodes } = useGLTF(modelUrl, false, false);
  const model = useMemo(() => readModel(nodes, modelUrl), [nodes, modelUrl]);
  const hull = useDisposable(() => groupHullByFinish(model.hull.geometry), [model.hull.geometry]);
  const finishes = useDisposable(
    () => createFinishes(bakedMaterial(model.hull, modelUrl)),
    [model.hull, modelUrl],
  );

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
