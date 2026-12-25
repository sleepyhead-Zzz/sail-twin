import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Color, DoubleSide, Quaternion, ShaderMaterial, type Group, type Mesh } from "three";
import { MAX_COMPARISON_VESSELS, multiVesselChannel } from "@/store";
import { useDisposable } from "../useDisposable";
import { applyBoatPose } from "./boatPose";
import {
  createBoomGeometry,
  createCoachroofGeometry,
  createDeckGeometry,
  createHullGeometry,
  createMastGeometry,
  createRudderGeometry,
} from "./hullGeometry";
import { PROCEDURAL_RIG, createSailGeometry } from "./sailGeometry";

const HOLO_VERTEX = /* glsl */ `
varying vec3 vNormalWorld;
varying vec3 vWorldPos;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorldPos = world.xyz;
  vNormalWorld = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const HOLO_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying vec3 vNormalWorld;
varying vec3 vWorldPos;
void main() {
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  vec3 normal = normalize(vNormalWorld);
  if (!gl_FrontFacing) normal = -normal;
  float ndotv = clamp(abs(dot(normal, viewDir)), 0.0, 1.0);
  float fresnel = pow(1.0 - ndotv, 2.2);
  vec3 tint = mix(uColor * 0.72, uColor * 1.12 + vec3(0.14), fresnel);
  float alpha = (0.16 + 0.62 * fresnel) * uOpacity;
  gl_FragColor = vec4(tint, clamp(alpha, 0.0, 0.85));
  #include <colorspace_fragment>
}
`;

function createGhostGeometries() {
  const hull = createHullGeometry();
  const deck = createDeckGeometry();
  const coachroof = createCoachroofGeometry();
  const mast = createMastGeometry();
  const boom = createBoomGeometry();
  const rudder = createRudderGeometry();
  const mainSail = createSailGeometry(PROCEDURAL_RIG.mainSail);
  const jibSail = createSailGeometry(PROCEDURAL_RIG.jibSail);
  // Pre-compute vertex normals for smooth Fresnel shading on flat sail meshes.
  mainSail.computeVertexNormals();
  jibSail.computeVertexNormals();
  const all = [hull, deck, coachroof, mast, boom, rudder, mainSail, jibSail];
  return {
    hull,
    deck,
    coachroof,
    mast,
    boom,
    rudder,
    mainSail,
    jibSail,
    dispose() {
      for (const geometry of all) geometry.dispose();
    },
  };
}

function createGhostSlotMaterials() {
  const materials = Array.from(
    { length: MAX_COMPARISON_VESSELS },
    () =>
      new ShaderMaterial({
        uniforms: {
          uColor: { value: new Color("#38bdf8") },
          uOpacity: { value: 0.78 },
        },
        vertexShader: HOLO_VERTEX,
        fragmentShader: HOLO_FRAGMENT,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
      }),
  );
  const cachedColors = Array.from({ length: MAX_COMPARISON_VESSELS }, () => "");
  return {
    materials,
    syncAppearance(slotIndex: number, color: string, isGhost: boolean) {
      const material = materials[slotIndex]!;
      if (cachedColors[slotIndex] !== color) {
        cachedColors[slotIndex] = color;
        (material.uniforms.uColor!.value as Color).set(color);
      }
      material.uniforms.uOpacity!.value = isGhost ? 0.72 : 0.85;
    },
    dispose() {
      for (const material of materials) material.dispose();
    },
  };
}

interface GhostSlotRefs {
  root: Group | null;
  rudderPivot: Group | null;
  boomPivot: Group | null;
  forestayPivot: Group | null;
  jibMesh: Mesh | null;
}

const SLOT_INDICES = Array.from({ length: MAX_COMPARISON_VESSELS }, (_, i) => i);

/**
 * Renders up to 6 translucent holographic Fresnel comparison / coach ghost boats
 * directly from `multiVesselChannel` with zero shadows and zero per-frame allocations.
 */
export function GhostSailboat() {
  const geom = useDisposable(createGhostGeometries);
  const slotMaterials = useDisposable(createGhostSlotMaterials);
  const undoPivotRef = useRef(new Quaternion());
  const slotsRef = useRef<GhostSlotRefs[]>(
    SLOT_INDICES.map(() => ({
      root: null,
      rudderPivot: null,
      boomPivot: null,
      forestayPivot: null,
      jibMesh: null,
    })),
  );

  useFrame(() => {
    const slotRefs = slotsRef.current;
    const undoPivot = undoPivotRef.current;
    for (let i = 0; i < MAX_COMPARISON_VESSELS; i++) {
      const refs = slotRefs[i]!;
      const root = refs.root;
      if (!root) continue;

      const slot = multiVesselChannel.getSlot(i);
      if (!slot || !slot.active) {
        root.visible = false;
        continue;
      }

      root.visible = true;
      const pose = slot.pose;
      applyBoatPose(root, pose);

      if (refs.rudderPivot) refs.rudderPivot.rotation.y = pose.rudderAngleRad;
      if (refs.boomPivot) refs.boomPivot.rotation.y = pose.mainSailAngleRad;
      if (refs.forestayPivot) {
        refs.forestayPivot.rotation.y = pose.jibSailAngleRad;
        if (refs.jibMesh) {
          refs.jibMesh.quaternion
            .setFromAxisAngle(PROCEDURAL_RIG.forestayAxis, pose.jibSailAngleRad)
            .premultiply(undoPivot.copy(refs.forestayPivot.quaternion).invert());
        }
      }

      slotMaterials.syncAppearance(i, slot.color, slot.isGhost);
    }
  });

  return (
    <group name="GhostFleetRoot">
      {SLOT_INDICES.map((slotIndex) => {
        const material = slotMaterials.materials[slotIndex]!;
        return (
          <group
            key={slotIndex}
            name={`GhostVesselSlot-${slotIndex}`}
            visible={false}
            ref={(el) => {
              slotsRef.current[slotIndex]!.root = el;
            }}
          >
            <mesh geometry={geom.hull} material={material} renderOrder={4} />
            <mesh geometry={geom.deck} material={material} renderOrder={4} />
            <mesh geometry={geom.coachroof} material={material} renderOrder={4} />
            <group
              position={[...PROCEDURAL_RIG.rudderPivot]}
              ref={(el) => {
                slotsRef.current[slotIndex]!.rudderPivot = el;
              }}
            >
              <mesh geometry={geom.rudder} material={material} renderOrder={4} />
            </group>
            <group position={[...PROCEDURAL_RIG.mastGroup]}>
              <mesh geometry={geom.mast} material={material} renderOrder={4} />
              <group
                position={[...PROCEDURAL_RIG.boomPivot]}
                ref={(el) => {
                  slotsRef.current[slotIndex]!.boomPivot = el;
                }}
              >
                <mesh geometry={geom.boom} material={material} renderOrder={4} />
                <mesh geometry={geom.mainSail} material={material} renderOrder={4} />
              </group>
              <group
                position={[...PROCEDURAL_RIG.forestayPivot]}
                ref={(el) => {
                  slotsRef.current[slotIndex]!.forestayPivot = el;
                }}
              >
                <mesh
                  geometry={geom.jibSail}
                  material={material}
                  renderOrder={4}
                  ref={(el) => {
                    slotsRef.current[slotIndex]!.jibMesh = el;
                  }}
                />
              </group>
            </group>
          </group>
        );
      })}
    </group>
  );
}
