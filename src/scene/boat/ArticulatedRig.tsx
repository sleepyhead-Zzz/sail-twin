import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFrame } from "@react-three/fiber";
import { Quaternion, type Group, type Mesh } from "three";
import { BOAT_NODE_NAMES } from "@/contracts";
import { telemetryChannel } from "@/store";
import { TextureUniform, tileColorTexture } from "../TextureUniform";
import { applyBoatPose } from "./boatPose";
import { createSailGeometry, type RigLayout, type SailPlan } from "./sailGeometry";
import {
  assembleSailUniforms,
  computeSailVisualState,
  createSailDepthMaterial,
  createSailMaterial,
  createSailUniforms,
  type SailUniforms,
} from "./sailShader";

interface Props {
  readonly layout: RigLayout;
  readonly hull: ReactNode;
  readonly rudder: ReactNode;
  readonly spars: ReactNode;
  readonly boom: ReactNode;
}

function createSail(plan: SailPlan, uniforms: SailUniforms, battens: boolean) {
  return {
    geometry: createSailGeometry(plan),
    material: createSailMaterial(plan, uniforms, battens),
    customDepthMaterial: createSailDepthMaterial(plan, uniforms),
  };
}

function createSails({ mainSail, jibSail }: RigLayout) {
  const uniforms = createSailUniforms();
  const main = createSail(mainSail, uniforms, true);
  const jib = createSail(jibSail, uniforms, false);
  return {
    uniforms,
    main,
    jib,
    dispose() {
      for (const resource of [...Object.values(main), ...Object.values(jib)]) resource.dispose();
    },
  };
}

function createMotion() {
  return {
    sail: { camberSigned: 0, luffIntensity: 0 },
    lastTimeSec: Number.NEGATIVE_INFINITY,
    undoPivot: new Quaternion(),
  };
}

/** The boat's moving hierarchy, flying shader-driven sails from whichever model fills the slots. */
export function ArticulatedRig({ layout, hull, rudder, spars, boom }: Props) {
  const boatRootRef = useRef<Group>(null);
  const rudderPivotRef = useRef<Group>(null);
  const boomPivotRef = useRef<Group>(null);
  const forestayPivotRef = useRef<Group>(null);
  const jibSailRef = useRef<Mesh>(null);
  const motionRef = useRef(createMotion());
  const [sails] = useState(() => createSails(layout));
  useEffect(() => () => sails.dispose(), [sails]);

  useFrame(() => {
    const boatRoot = boatRootRef.current;
    const rudderPivot = rudderPivotRef.current;
    const boomPivot = boomPivotRef.current;
    const forestayPivot = forestayPivotRef.current;
    const jib = jibSailRef.current;
    if (!boatRoot || !rudderPivot || !boomPivot || !forestayPivot || !jib) return;

    const frame = telemetryChannel.getLiveFrame();
    applyBoatPose(boatRoot, frame);
    rudderPivot.rotation.y = frame.rudderAngleRad;
    boomPivot.rotation.y = frame.mainSailAngleRad;
    forestayPivot.rotation.y = frame.jibSailAngleRad;

    // The pivot turns about vertical but the forestay is raked. Swap that turn for the same turn
    // about the stay, or the luff would swing metres away from its wire.
    const motion = motionRef.current;
    jib.quaternion
      .setFromAxisAngle(layout.forestayAxis, frame.jibSailAngleRad)
      .premultiply(motion.undoPivot.copy(forestayPivot.quaternion).invert());

    const dtSec = frame.timestampSec - motion.lastTimeSec;
    motion.lastTimeSec = frame.timestampSec;
    computeSailVisualState(frame, motion.sail.camberSigned, dtSec, motion.sail);
    assembleSailUniforms(motion.sail, frame.timestampSec, sails.uniforms);
  });

  return (
    <group ref={boatRootRef} name={BOAT_NODE_NAMES.BoatRoot}>
      <group name={BOAT_NODE_NAMES.HullSlot}>{hull}</group>
      <group
        ref={rudderPivotRef}
        name={BOAT_NODE_NAMES.RudderPivot}
        position={[...layout.rudderPivot]}
      >
        {rudder}
      </group>
      <group name={BOAT_NODE_NAMES.MastGroup} position={[...layout.mastGroup]}>
        {spars}
        <group ref={boomPivotRef} name={BOAT_NODE_NAMES.BoomPivot} position={[...layout.boomPivot]}>
          {boom}
          <mesh {...sails.main} name={BOAT_NODE_NAMES.MainSailMesh} castShadow receiveShadow />
        </group>
        <group
          ref={forestayPivotRef}
          name={BOAT_NODE_NAMES.ForestayPivot}
          position={[...layout.forestayPivot]}
        >
          <mesh
            {...sails.jib}
            ref={jibSailRef}
            name={BOAT_NODE_NAMES.JibSailMesh}
            castShadow
            receiveShadow
          />
        </group>
      </group>
      <TextureUniform
        url="/textures/sail_weave.webp"
        uniform={sails.uniforms.uWeave}
        onLoad={tileColorTexture}
      />
    </group>
  );
}
