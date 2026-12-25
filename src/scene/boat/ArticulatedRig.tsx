import { useEffect, useRef, type ReactNode } from "react";
import { useFrame } from "@react-three/fiber";
import { BoxGeometry, MeshBasicMaterial, Quaternion, type Group, type Mesh } from "three";
import { BOAT_NODE_NAMES } from "@/contracts";
import { getVesselProfile } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { TextureUniform, tileColorTexture } from "../TextureUniform";
import { useDisposable } from "../useDisposable";
import { NavigationLights } from "./NavigationLights";
import { MastheadWindex, SternEnsign } from "./VesselDetails";
import { applyBoatPose } from "./boatPose";
import { createSailInsigniaTexture } from "./sailCanvasTextures";
import { createSailGeometry, type Point, type RigLayout, type SailPlan } from "./sailGeometry";
import {
  applyVesselSailStyle,
  createIndependentRigSailMotion,
  createSailDepthMaterial,
  createSailMaterial,
  createSailUniforms,
  getReefHoistScale,
  getVesselSailStyle,
  updateRigSailUniforms,
  type SailUniforms,
} from "./sailShader";

interface Props {
  readonly layout: RigLayout;
  readonly hull: ReactNode;
  readonly rudder: ReactNode;
  readonly spars: ReactNode;
  readonly boom: ReactNode;
}

const TELLTALE_LEVELS = [0.28, 0.54, 0.78] as const;
const STERN_ENSIGN_POS: Point = [0.92, 1.24, 5.12];

function createSail(plan: SailPlan, uniforms: SailUniforms, battens: boolean) {
  return {
    geometry: createSailGeometry(plan),
    material: createSailMaterial(plan, uniforms, battens),
    customDepthMaterial: createSailDepthMaterial(plan, uniforms),
  };
}

function createTellTaleAssets() {
  // Ribbon extending aft along +Z from its tack attachment point.
  const geometry = new BoxGeometry(0.012, 0.032, 0.34);
  geometry.translate(0, 0, 0.17);
  const portRed = new MeshBasicMaterial({ color: "#f43f5e" });
  const stbdGreen = new MeshBasicMaterial({ color: "#10b981" });
  const leechYarn = new MeshBasicMaterial({ color: "#fb923c" });
  return {
    geometry,
    portRed,
    stbdGreen,
    leechYarn,
    dispose() {
      geometry.dispose();
      portRed.dispose();
      stbdGreen.dispose();
      leechYarn.dispose();
    },
  };
}

function createSails({ mainSail, jibSail }: RigLayout) {
  const mainUniforms = createSailUniforms();
  const jibUniforms = createSailUniforms();
  const main = createSail(mainSail, mainUniforms, true);
  const jib = createSail(jibSail, jibUniforms, false);
  return {
    mainUniforms,
    jibUniforms,
    main,
    jib,
    bindInsignia(texture: typeof mainUniforms.uInsignia.value) {
      mainUniforms.uInsignia.value = texture;
    },
    dispose() {
      for (const resource of [...Object.values(main), ...Object.values(jib)]) resource.dispose();
    },
  };
}

function createMotion() {
  return {
    sails: createIndependentRigSailMotion(),
    lastTimeSec: Number.NEGATIVE_INFINITY,
    undoPivot: new Quaternion(),
    visualScale: 1,
    reefScaleY: 1,
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function computeLeechPoint(plan: SailPlan, v: number): readonly [number, number, number] {
  const y = lerp(plan.clew[1], plan.head[1], v);
  const z =
    lerp(plan.clew[2], plan.head[2] + plan.headChordM, v) + plan.roachM * Math.sin(Math.PI * v);
  return [0, y, z];
}

function computeLuffTellTalePoint(plan: SailPlan, v: number): readonly [number, number, number] {
  const luffY = lerp(plan.tack[1], plan.head[1], v);
  const luffZ = lerp(plan.tack[2], plan.head[2], v);
  const leechY = lerp(plan.clew[1], plan.head[1], v);
  const leechZ = lerp(plan.clew[2], plan.head[2] + plan.headChordM, v);
  return [0, lerp(luffY, leechY, 0.24), lerp(luffZ, leechZ, 0.24)];
}

/** The boat's moving hierarchy, flying independent shader-driven sails, reefing, tell-tales, windex, ensign, and nav lights. */
export function ArticulatedRig({ layout, hull, rudder, spars, boom }: Props) {
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const sailStyle = getVesselSailStyle(vesselProfileId);

  const boatRootRef = useRef<Group>(null);
  const rudderPivotRef = useRef<Group>(null);
  const boomPivotRef = useRef<Group>(null);
  const mainSailGroupRef = useRef<Group>(null);
  const forestayPivotRef = useRef<Group>(null);
  const jibPivotAlignRef = useRef<Group>(null);
  const mainTellTaleRefs = useRef<(Mesh | null)[]>([null, null, null]);
  const jibTellTaleRefs = useRef<(Mesh | null)[]>([null, null, null, null, null, null]);
  const motionRef = useRef<ReturnType<typeof createMotion> | null>(null);
  const sails = useDisposable(() => createSails(layout), [layout]);
  const tellTales = useDisposable(createTellTaleAssets);
  const insigniaTexture = useDisposable(
    () => createSailInsigniaTexture(vesselProfileId),
    [vesselProfileId],
  );

  useEffect(() => {
    applyVesselSailStyle(vesselProfileId, true, sails.mainUniforms);
    applyVesselSailStyle(vesselProfileId, false, sails.jibUniforms);
    sails.bindInsignia(insigniaTexture);
  }, [vesselProfileId, sails, insigniaTexture]);

  const windexPos: Point = [0, layout.boomPivot[1] + layout.mainSail.head[1] + 0.35, 0.06];

  useFrame((_, delta) => {
    const boatRoot = boatRootRef.current;
    const rudderPivot = rudderPivotRef.current;
    const boomPivot = boomPivotRef.current;
    const forestayPivot = forestayPivotRef.current;
    const jibAligned = jibPivotAlignRef.current;
    if (!boatRoot || !rudderPivot || !boomPivot || !forestayPivot || !jibAligned) return;

    const frame = telemetryChannel.getLiveFrame();
    const { vesselProfileId: liveVesselId, reefLevel } = useAppStore.getState();
    const vessel = getVesselProfile(liveVesselId);
    const motion = (motionRef.current ??= createMotion());

    applyBoatPose(boatRoot, frame);
    // Smoothly scale the 3D vessel to match the active 7m / 11m / 13m profile.
    const smoothDt = Math.min(Math.max(delta, 0), 0.1);
    const scaleBlend = smoothDt > 0 ? 1 - Math.exp(-smoothDt / 0.18) : 1;
    motion.visualScale += (vessel.visualScale - motion.visualScale) * scaleBlend;
    boatRoot.scale.setScalar(motion.visualScale);

    rudderPivot.rotation.y = frame.rudderAngleRad;
    boomPivot.rotation.y = frame.mainSailAngleRad;
    forestayPivot.rotation.y = frame.jibSailAngleRad;

    // The pivot turns about vertical but the forestay is raked. Swap that turn for the same turn
    // about the stay, or the luff would swing metres away from its wire.
    jibAligned.quaternion
      .setFromAxisAngle(layout.forestayAxis, frame.jibSailAngleRad)
      .premultiply(motion.undoPivot.copy(forestayPivot.quaternion).invert());

    const dtSec = frame.timestampSec - motion.lastTimeSec;
    motion.lastTimeSec = frame.timestampSec;
    updateRigSailUniforms(
      frame,
      vessel.noGoRad,
      motion.sails,
      sails.mainUniforms,
      sails.jibUniforms,
      dtSec,
    );

    // Visually reef the mainsail cleanly down toward the boom tack.
    const targetReefScale = getReefHoistScale(reefLevel);
    motion.reefScaleY += (targetReefScale - motion.reefScaleY) * scaleBlend;
    const mainGroup = mainSailGroupRef.current;
    if (mainGroup) {
      const tackY = layout.mainSail.tack[1];
      mainGroup.scale.set(1, motion.reefScaleY, 1);
      mainGroup.position.set(0, tackY * (1 - motion.reefScaleY), 0);
    }

    // Animate main leech & jib luff tell-tales (stream clean when filled, flutter wildly when luffing).
    const t = frame.timestampSec;
    const mainLuff = motion.sails.main.luffIntensity;
    const mainCamber = motion.sails.main.camberSigned;
    for (let i = 0; i < TELLTALE_LEVELS.length; i++) {
      const yarn = mainTellTaleRefs.current[i];
      if (!yarn) continue;
      const flutter = mainLuff * Math.sin(t * (14 + i * 3.1) + i * 1.9);
      yarn.rotation.y = mainCamber * 0.25 + flutter * 0.85;
      yarn.rotation.x = Math.abs(flutter) * 0.45 - (1 - mainLuff) * 0.04;
    }

    const jibLuff = motion.sails.jib.luffIntensity;
    const jibCamber = motion.sails.jib.camberSigned;
    for (let i = 0; i < TELLTALE_LEVELS.length; i++) {
      const portYarn = jibTellTaleRefs.current[i * 2];
      const stbdYarn = jibTellTaleRefs.current[i * 2 + 1];
      const wave = Math.sin(t * (16 + i * 2.7) + i * 2.3);
      const leeFlutter = jibLuff * wave;
      if (portYarn) {
        portYarn.rotation.y = jibCamber * 0.18 - leeFlutter * 0.9;
        portYarn.rotation.x = jibLuff * Math.abs(wave) * 0.55;
      }
      if (stbdYarn) {
        stbdYarn.rotation.y = jibCamber * 0.18 + leeFlutter * 0.9;
        stbdYarn.rotation.x = jibLuff * Math.abs(wave) * 0.55;
      }
    }
  });

  return (
    <group ref={boatRootRef} name={BOAT_NODE_NAMES.BoatRoot}>
      <group name={BOAT_NODE_NAMES.HullSlot}>{hull}</group>
      <SternEnsign position={STERN_ENSIGN_POS} />
      <NavigationLights />
      <group
        ref={rudderPivotRef}
        name={BOAT_NODE_NAMES.RudderPivot}
        position={[...layout.rudderPivot]}
      >
        {rudder}
      </group>
      <group name={BOAT_NODE_NAMES.MastGroup} position={[...layout.mastGroup]}>
        {spars}
        <MastheadWindex position={windexPos} />
        <group ref={boomPivotRef} name={BOAT_NODE_NAMES.BoomPivot} position={[...layout.boomPivot]}>
          {boom}
          <group ref={mainSailGroupRef}>
            <mesh {...sails.main} name={BOAT_NODE_NAMES.MainSailMesh} castShadow receiveShadow />
            {TELLTALE_LEVELS.map((v, idx) => {
              const pt = computeLeechPoint(layout.mainSail, v);
              return (
                <mesh
                  key={idx}
                  ref={(el) => {
                    mainTellTaleRefs.current[idx] = el;
                  }}
                  position={[pt[0], pt[1], pt[2]]}
                  geometry={tellTales.geometry}
                  material={tellTales.leechYarn}
                />
              );
            })}
          </group>
        </group>
        <group
          ref={forestayPivotRef}
          name={BOAT_NODE_NAMES.ForestayPivot}
          position={[...layout.forestayPivot]}
        >
          <group ref={jibPivotAlignRef}>
            <mesh {...sails.jib} name={BOAT_NODE_NAMES.JibSailMesh} castShadow receiveShadow />
            {TELLTALE_LEVELS.map((v, idx) => {
              const pt = computeLuffTellTalePoint(layout.jibSail, v);
              return (
                <group key={idx} position={[pt[0], pt[1], pt[2]]}>
                  <mesh
                    ref={(el) => {
                      jibTellTaleRefs.current[idx * 2] = el;
                    }}
                    position={[-0.035, 0, 0]}
                    geometry={tellTales.geometry}
                    material={tellTales.portRed}
                  />
                  <mesh
                    ref={(el) => {
                      jibTellTaleRefs.current[idx * 2 + 1] = el;
                    }}
                    position={[0.035, 0, 0]}
                    geometry={tellTales.geometry}
                    material={tellTales.stbdGreen}
                  />
                </group>
              );
            })}
          </group>
        </group>
      </group>
      <TextureUniform
        key={`main-${sailStyle.textureUrl}`}
        url={sailStyle.textureUrl}
        uniform={sails.mainUniforms.uWeave}
        onLoad={tileColorTexture}
      />
      <TextureUniform
        key={`jib-${sailStyle.textureUrl}`}
        url={sailStyle.textureUrl}
        uniform={sails.jibUniforms.uWeave}
        onLoad={tileColorTexture}
      />
    </group>
  );
}
