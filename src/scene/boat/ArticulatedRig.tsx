import { useEffect, useRef, type ReactNode } from "react";
import { useFrame } from "@react-three/fiber";
import { Quaternion, type Group } from "three";
import { BOAT_NODE_NAMES, type VesselProfileId } from "@/contracts";
import { getVesselProfile } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { boatMirror, updateMirrorPose, updateMirrorSail } from "../ocean/boatMirror";
import { TextureUniform, tileColorTexture } from "../TextureUniform";
import { useDisposable } from "../useDisposable";
import { NavigationLights } from "./NavigationLights";
import { SheetLines } from "./SheetLines";
import { LEECH_YARNS, LUFF_YARNS, TellTales } from "./TellTales";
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
import type { RigFittings } from "./vesselVisuals";

interface Props {
  readonly vesselId: VesselProfileId;
  readonly layout: RigLayout;
  readonly fittings: RigFittings;
  /** 1 for models built at true size; the procedural 11 m stand-in is scaled to its class. */
  readonly scale: number;
  readonly hull: ReactNode;
  readonly rudder: ReactNode;
  readonly spars: ReactNode;
  readonly boom: ReactNode;
}

const REEF_EASE_SEC = 0.18;

function createSail(plan: SailPlan, uniforms: SailUniforms, battens: boolean) {
  return {
    geometry: createSailGeometry(plan),
    material: createSailMaterial(plan, uniforms, battens),
    customDepthMaterial: createSailDepthMaterial(plan, uniforms),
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
    reefScaleY: 1,
  };
}

/** The boat's moving hierarchy: shader-driven sails, reefing, sheets, tell-tales, windex, ensign and lights. */
export function ArticulatedRig({
  vesselId,
  layout,
  fittings,
  scale,
  hull,
  rudder,
  spars,
  boom,
}: Props) {
  const sailStyle = getVesselSailStyle(vesselId);

  const boatRootRef = useRef<Group>(null);
  const rudderPivotRef = useRef<Group>(null);
  const boomPivotRef = useRef<Group>(null);
  const mainSailGroupRef = useRef<Group>(null);
  const forestayPivotRef = useRef<Group>(null);
  const jibPivotAlignRef = useRef<Group>(null);
  const updateSheetsRef = useRef<(() => void) | null>(null);
  const motionRef = useRef<ReturnType<typeof createMotion> | null>(null);
  const sails = useDisposable(() => createSails(layout), [layout]);
  const insigniaTexture = useDisposable(() => createSailInsigniaTexture(vesselId), [vesselId]);

  useEffect(() => {
    boatMirror.setVessel(vesselId);
    applyVesselSailStyle(vesselId, true, sails.mainUniforms);
    applyVesselSailStyle(vesselId, false, sails.jibUniforms);
    sails.bindInsignia(insigniaTexture);
  }, [vesselId, sails, insigniaTexture]);

  const windexPos: Point = [0, fittings.mastheadY - layout.mastGroup[1], 0.16];

  useFrame((_, delta) => {
    const boatRoot = boatRootRef.current;
    const rudderPivot = rudderPivotRef.current;
    const boomPivot = boomPivotRef.current;
    const forestayPivot = forestayPivotRef.current;
    const jibAligned = jibPivotAlignRef.current;
    if (!boatRoot || !rudderPivot || !boomPivot || !forestayPivot || !jibAligned) return;

    const frame = telemetryChannel.getLiveFrame();
    const { reefLevel } = useAppStore.getState();
    const motion = (motionRef.current ??= createMotion());

    applyBoatPose(boatRoot, frame);
    updateMirrorPose(boatRoot);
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
      getVesselProfile(vesselId).noGoRad,
      motion.sails,
      sails.mainUniforms,
      sails.jibUniforms,
      dtSec,
    );

    // Visually reef the mainsail cleanly down toward the boom tack.
    const targetReefScale = getReefHoistScale(reefLevel);
    motion.reefScaleY +=
      (targetReefScale - motion.reefScaleY) *
      (1 - Math.exp(-Math.min(Math.max(delta, 0), 0.1) / REEF_EASE_SEC));
    const mainGroup = mainSailGroupRef.current;
    if (mainGroup) {
      const tackY = layout.mainSail.tack[1];
      mainGroup.scale.set(1, motion.reefScaleY, 1);
      mainGroup.position.set(0, tackY * (1 - motion.reefScaleY), 0);
    }

    if (mainGroup) updateMirrorSail(0, layout.mainSail, mainGroup, boatRoot);
    updateMirrorSail(1, layout.jibSail, jibAligned, boatRoot);
    updateSheetsRef.current?.();
  });

  return (
    <group ref={boatRootRef} name={BOAT_NODE_NAMES.BoatRoot} scale={scale}>
      <group name={BOAT_NODE_NAMES.HullSlot}>{hull}</group>
      <SternEnsign position={fittings.ensign} scale={fittings.ensignScale} />
      <NavigationLights fittings={fittings} mastZ={layout.mastGroup[2]} />
      <SheetLines
        layout={layout}
        fittings={fittings}
        boatRoot={boatRootRef}
        boomPivot={boomPivotRef}
        jib={jibPivotAlignRef}
        updateRef={updateSheetsRef}
      />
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
            <TellTales plan={layout.mainSail} yarns={LEECH_YARNS} uniforms={sails.mainUniforms} />
          </group>
        </group>
        <group
          ref={forestayPivotRef}
          name={BOAT_NODE_NAMES.ForestayPivot}
          position={[...layout.forestayPivot]}
        >
          <group ref={jibPivotAlignRef}>
            <mesh {...sails.jib} name={BOAT_NODE_NAMES.JibSailMesh} castShadow receiveShadow />
            <TellTales plan={layout.jibSail} yarns={LUFF_YARNS} uniforms={sails.jibUniforms} />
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
