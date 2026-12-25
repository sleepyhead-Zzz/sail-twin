import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type { Group, Mesh, PointLight } from "three";
import type { HarborObstacleSpec, Vec3, WeatherPresetId } from "@/contracts";
import { TextureUniform } from "../../TextureUniform";
import { useDisposable } from "../../useDisposable";
import {
  LANTERN_ROOM_Y,
  createBreakwaterParts,
  createChannelPostParts,
  createPierParts,
} from "./geometries";
import {
  createBeaconLantern,
  createLighthouseAssets,
  type BeaconColor,
  type HarborMaterials,
  type PhotoSlot,
} from "./materials";
import { BEAM_SWEEP_RAD_PER_SEC, LAMP_COLOR, computeLighthouseBeamStrength } from "./shaders";

const BEACON_GLOW: Readonly<Record<BeaconColor, string>> = {
  red: "#ff3333",
  green: "#22ff77",
  white: "#fff8e6",
};
const BEACON_PULSE_RAD_PER_SEC = (2 * Math.PI) / 3.2;

/** Deterministic initial flash phase per beacon id so neighboring beacons pulse asynchronously. */
function beaconInitialPhaseRad(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0;
  }
  return ((hash >>> 0) % 6283) / 1000;
}

export function PhotoTextures({ slots }: { readonly slots: readonly PhotoSlot[] }) {
  return slots.map((slot) => <TextureUniform key={slot.url} {...slot} />);
}

interface StructureProps {
  readonly obstacle: HarborObstacleSpec;
  readonly materials: HarborMaterials;
}

export function BreakwaterStructure({
  obstacle,
  materials,
  obstacles,
}: StructureProps & { readonly obstacles: readonly HarborObstacleSpec[] }) {
  const parts = useDisposable(
    () => createBreakwaterParts(obstacle, obstacles),
    [obstacle, obstacles],
  );
  return (
    <group
      name={`harbor-breakwater-${obstacle.id}`}
      position={[obstacle.center.x, obstacle.center.y, obstacle.center.z]}
      rotation={[0, -obstacle.yawRad, 0]}
    >
      <mesh geometry={parts.armor} material={materials.armorFaces} castShadow receiveShadow />
      <mesh geometry={parts.crown} material={materials.concrete} castShadow receiveShadow />
      <mesh geometry={parts.foam} material={materials.foamSkirt} renderOrder={1} />
    </group>
  );
}

export function PierDockStructure({ obstacle, materials }: StructureProps) {
  const parts = useDisposable(() => createPierParts(obstacle), [obstacle]);
  return (
    <group
      name={`harbor-dock-${obstacle.id}`}
      position={[obstacle.center.x, obstacle.center.y, obstacle.center.z]}
      rotation={[0, -obstacle.yawRad, 0]}
    >
      <mesh geometry={parts.pontoon} material={materials.concrete} castShadow receiveShadow />
      <mesh geometry={parts.deck} material={materials.timberDeck} castShadow receiveShadow />
      <mesh geometry={parts.fenders} material={materials.rubberFender} castShadow />
      <mesh geometry={parts.bollards} material={materials.steelBollard} castShadow />
      <mesh geometry={parts.foam} material={materials.foamSkirt} renderOrder={1} />
    </group>
  );
}

export function ChannelPostStructure({
  obstacle,
  materials,
  nightBoost,
}: StructureProps & { readonly nightBoost: number }) {
  const parts = useDisposable(() => createChannelPostParts(obstacle), [obstacle]);
  const color = obstacle.beaconColor ?? "white";
  const lantern = useDisposable(() => createBeaconLantern(color), [color]);
  const lightRef = useRef<PointLight>(null);
  const phaseRef = useRef<number | null>(null);

  useFrame((_, delta) => {
    const phase =
      ((phaseRef.current ?? beaconInitialPhaseRad(obstacle.id)) +
        delta * BEACON_PULSE_RAD_PER_SEC) %
      (2 * Math.PI);
    phaseRef.current = phase;
    const level = nightBoost * (0.65 + 0.35 * Math.sin(phase));
    lantern.setLevel(level);
    if (lightRef.current) lightRef.current.intensity = 6.5 * level;
  });

  return (
    <group
      name={`harbor-beacon-${obstacle.id}`}
      position={[obstacle.center.x, obstacle.center.y, obstacle.center.z]}
      rotation={[0, -obstacle.yawRad, 0]}
    >
      <mesh geometry={parts.pile} material={materials.stoneArmor} castShadow receiveShadow />
      <mesh geometry={parts.column} material={materials.postColumn} castShadow />
      <mesh name="harbor-beacon-lantern" geometry={parts.lantern} material={lantern.material} />
      <mesh geometry={parts.cage} material={materials.wroughtIron} castShadow />
      {color === "red" && <mesh geometry={parts.can} material={materials.daymarkRed} castShadow />}
      {color === "green" && (
        <mesh geometry={parts.cone} material={materials.daymarkGreen} castShadow />
      )}
      {/* Always mounted, dark by day: a changing light count would recompile every lit material. */}
      <pointLight
        ref={lightRef}
        position={[0, parts.lanternY, 0]}
        color={BEACON_GLOW[color]}
        intensity={0}
        distance={36}
        decay={2}
      />
    </group>
  );
}

export function HarborLighthouse({
  pose,
  materials,
  weather,
  nightBoost,
}: {
  readonly pose: Vec3;
  readonly materials: HarborMaterials;
  readonly weather: WeatherPresetId;
  readonly nightBoost: number;
}) {
  const opticRef = useRef<Group>(null);
  const beamRef = useRef<Mesh>(null);
  const assets = useDisposable(() => createLighthouseAssets(-pose.y), [pose.y]);

  useFrame(({ camera }, delta) => {
    const optic = opticRef.current;
    const beam = beamRef.current;
    if (!optic || !beam) return;
    const turn = (optic.rotation.y + delta * BEAM_SWEEP_RAD_PER_SEC) % (2 * Math.PI);
    optic.rotation.y = turn;
    const toEyeX = camera.position.x - pose.x;
    const toEyeZ = camera.position.z - pose.z;
    const alongBeam = Math.abs(toEyeX * Math.sin(turn) + toEyeZ * Math.cos(turn));
    const aim = alongBeam / Math.max(Math.hypot(toEyeX, toEyeZ), 1e-3);
    beam.visible = assets.shine(computeLighthouseBeamStrength(weather), aim, delta) > 0.004;
  });

  return (
    <group name="harbor-lighthouse" position={[pose.x, pose.y, pose.z]}>
      <mesh geometry={assets.plinth} material={materials.stoneArmor} castShadow receiveShadow />
      <mesh geometry={assets.tower} material={assets.masonry} castShadow receiveShadow />
      <mesh geometry={assets.ironwork} material={materials.wroughtIron} castShadow />
      <mesh geometry={assets.dome} material={assets.domePaint} castShadow />
      <mesh geometry={assets.glass} material={assets.pane} />
      <group ref={opticRef} name="harbor-lighthouse-optic" position={[0, LANTERN_ROOM_Y, 0]}>
        <mesh geometry={assets.lens} material={assets.lamp} />
        <mesh ref={beamRef} geometry={assets.beam} material={assets.lightCone} />
      </group>
      {/* Floods the painted tower from the seaward side, which the moon leaves in the dark. */}
      <pointLight
        position={[2.6, 5.2, -3.3]}
        color={LAMP_COLOR}
        intensity={7 * nightBoost}
        distance={40}
        decay={2}
      />
      <PhotoTextures slots={assets.photos} />
    </group>
  );
}
