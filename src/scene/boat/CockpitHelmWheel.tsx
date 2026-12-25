import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  BoxGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  SphereGeometry,
  TorusGeometry,
  type Group,
  type Mesh,
} from "three";
import { telemetryChannel, useAppStore } from "@/store";
import { getWeatherAtmosphere } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";
import { createCompassCardTexture } from "./sailCanvasTextures";
import type { Point } from "./sailGeometry";

const WHEEL_GEAR_RATIO = 2.8;
const SPOKE_ANGLES = [0, 1, 2, 3, 4, 5].map((i) => (i * Math.PI) / 3);
const WINCH_SIDES = [-1, 1] as const;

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
        <mesh
          position={[0, -0.34, -0.1]}
          geometry={assets.pedestal}
          material={assets.pedestalMat}
          castShadow
        />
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
