import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  FrontSide,
  MeshBasicMaterial,
  Quaternion,
  ShaderMaterial,
  type Group,
  type Mesh,
} from "three";
import { BOAT_RIG_DIMENSIONS } from "@/contracts";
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
varying vec3 vLocalPos;
void main() {
  vLocalPos = position;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorldPos = world.xyz;
  vNormalWorld = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const GHOST_HOLO_FRAGMENT_GLSL = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uBaseAlpha;
varying vec3 vNormalWorld;
varying vec3 vWorldPos;
varying vec3 vLocalPos;
void main() {
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  vec3 normal = normalize(vNormalWorld);
  if (!gl_FrontFacing) normal = -normal;
  float ndotv = clamp(abs(dot(normal, viewDir)), 0.0, 1.0);
  float fresnel = pow(1.0 - ndotv, 2.0);
  // Subtle elevation sheen + clean Fresnel rim for America's Cup broadcast hologram clarity.
  float sheen = 0.04 * sin(vLocalPos.y * 14.0) + 0.04;
  vec3 tint = mix(uColor * 0.68, uColor * 1.18 + vec3(0.18), fresnel);
  float alpha = (uBaseAlpha + sheen + 0.62 * fresnel) * uOpacity;
  gl_FragColor = vec4(tint, clamp(alpha, 0.0, 0.88));
  #include <colorspace_fragment>
}
`;

/**
 * Builds a clean outward-wound transom bulkhead & cockpit flush cap matching the exact
 * stern silhouette of `createHullGeometry` / `createDeckGeometry`, eliminating any hollow
 * stern appearance when viewing GhostSailboat from astern.
 */
export function createGhostSternCapGeometry(): BufferGeometry {
  const { bowZ, sternZ, loaM, beamM, freeboardM, waterlineY } = BOAT_RIG_DIMENSIONS;
  const maxBeamS = 0.6;
  const canoeDepthM = 0.55;
  const deckCrownM = 0.06;
  const cockpitStartZ = 1.25;
  const cockpitEndZ = 4.5;
  const cockpitHalfWidth = 0.92;

  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const stationAt = (z: number) => (z - bowZ) / loaM;
  const maxHalfBeam = (s: number) => {
    const fore = Math.max(0, 1 - s / maxBeamS);
    const aft = Math.max(0, (s - maxBeamS) / (1 - maxBeamS));
    return (beamM / 2) * (1 - fore ** 2.1) * (1 - 0.26 * aft * aft);
  };
  const sheerY = (s: number) => waterlineY + freeboardM + 0.16 * Math.max(0, 1 - s / 0.62) ** 2;
  const canoeKeelY = (s: number) => {
    const deepest = 0.45;
    const depth =
      s < deepest
        ? lerp(canoeDepthM, 0.14, (1 - s / deepest) ** 2)
        : lerp(canoeDepthM, 0.12, ((s - deepest) / (1 - deepest)) ** 1.6);
    return waterlineY - depth;
  };
  const halfBeamAt = (s: number, y: number) => {
    const fullness = smoothstep(0.25, 0.6, s);
    const top = sheerY(s);
    const bottom = canoeKeelY(s);
    const widestY = lerp(top, waterlineY + 0.5 * freeboardM, fullness);
    const beam = maxHalfBeam(s);
    if (y > widestY) return beam * (1 - 0.06 * fullness * ((y - widestY) / (top - widestY)) ** 2);
    const exponent = lerp(1.2, 2.5, smoothstep(0, 0.45, s));
    const drop = Math.min(1, (widestY - y) / (widestY - bottom));
    return beam * (1 - drop ** exponent) ** (1 / exponent);
  };
  const deckYAt = (x: number, z: number) => {
    const s = stationAt(z);
    const edge = halfBeamAt(s, sheerY(s));
    const across = x / Math.max(edge, 1e-3);
    const crown = deckCrownM * (1 - smoothstep(0.9, 1, s));
    return sheerY(s) + crown * (1 - across * across);
  };

  const positions: number[] = [];
  const indices: number[] = [];

  // 1. Sealed transom bulkhead plate at s = 1 (reverse transom rake, outward +Z normal).
  const topY = sheerY(1);
  const bottomY = canoeKeelY(1);
  const rows = 16;
  const transomStart = 0;
  for (let r = 0; r <= rows; r++) {
    const t = r / rows;
    const y = lerp(bottomY, topY, t);
    const drop = (topY - y) / (topY - bottomY);
    const z = sternZ - 0.35 * drop + 0.004;
    const hb = r === 0 ? 0 : halfBeamAt(1, y);
    positions.push(-hb, y, z);
    positions.push(hb, y, z);
  }
  for (let r = 0; r < rows; r++) {
    const base = transomStart + r * 2;
    if (r > 0) indices.push(base, base + 1, base + 3);
    indices.push(base, base + 3, base + 2);
  }

  // 2. Flush cambered cockpit deck cap sealing the open cockpit well (outward +Y normal).
  const capStart = positions.length / 3;
  const zSegs = 12;
  const xCols = 9;
  for (let rz = 0; rz <= zSegs; rz++) {
    const z = lerp(cockpitStartZ, cockpitEndZ, rz / zSegs);
    const edge = halfBeamAt(stationAt(z), sheerY(stationAt(z)));
    const well = Math.min(cockpitHalfWidth, edge * 0.7) + 0.01;
    for (let cx = 0; cx < xCols; cx++) {
      const f = (cx / (xCols - 1)) * 2 - 1;
      const x = f * well;
      positions.push(x, deckYAt(x, z), z);
    }
  }
  for (let rz = 0; rz < zSegs; rz++) {
    for (let cx = 0; cx < xCols - 1; cx++) {
      const a = capStart + rz * xCols + cx;
      const b = a + xCols;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function createGhostGeometries() {
  const hull = createHullGeometry();
  const deck = createDeckGeometry();
  const sternCap = createGhostSternCapGeometry();
  const coachroof = createCoachroofGeometry();
  const mast = createMastGeometry();
  const boom = createBoomGeometry();
  const rudder = createRudderGeometry();
  const mainSail = createSailGeometry(PROCEDURAL_RIG.mainSail);
  const jibSail = createSailGeometry(PROCEDURAL_RIG.jibSail);
  // Pre-compute vertex normals for smooth Fresnel shading on flat sail meshes.
  mainSail.computeVertexNormals();
  jibSail.computeVertexNormals();
  const all = [hull, deck, sternCap, coachroof, mast, boom, rudder, mainSail, jibSail];
  return {
    hull,
    deck,
    sternCap,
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
  // Depth-only pre-pass occludes internal hull/stern walls so the translucent shell never looks hollow.
  const depthPrepass = new MeshBasicMaterial({
    colorWrite: false,
    depthWrite: true,
    side: FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });

  const solidMaterials = Array.from(
    { length: MAX_COMPARISON_VESSELS },
    () =>
      new ShaderMaterial({
        uniforms: {
          uColor: { value: new Color("#38bdf8") },
          uOpacity: { value: 0.82 },
          uBaseAlpha: { value: 0.24 },
        },
        vertexShader: HOLO_VERTEX,
        fragmentShader: GHOST_HOLO_FRAGMENT_GLSL,
        transparent: true,
        depthWrite: false,
        side: FrontSide,
      }),
  );

  const sailMaterials = Array.from(
    { length: MAX_COMPARISON_VESSELS },
    () =>
      new ShaderMaterial({
        uniforms: {
          uColor: { value: new Color("#38bdf8") },
          uOpacity: { value: 0.76 },
          uBaseAlpha: { value: 0.16 },
        },
        vertexShader: HOLO_VERTEX,
        fragmentShader: GHOST_HOLO_FRAGMENT_GLSL,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
      }),
  );

  const cachedColors = Array.from({ length: MAX_COMPARISON_VESSELS }, () => "");
  return {
    depthPrepass,
    solidMaterials,
    sailMaterials,
    syncAppearance(slotIndex: number, color: string, isGhost: boolean) {
      const solid = solidMaterials[slotIndex]!;
      const sail = sailMaterials[slotIndex]!;
      if (cachedColors[slotIndex] !== color) {
        cachedColors[slotIndex] = color;
        (solid.uniforms.uColor!.value as Color).set(color);
        (sail.uniforms.uColor!.value as Color).set(color);
      }
      solid.uniforms.uOpacity!.value = isGhost ? 0.78 : 0.9;
      sail.uniforms.uOpacity!.value = isGhost ? 0.7 : 0.82;
    },
    dispose() {
      depthPrepass.dispose();
      for (const material of solidMaterials) material.dispose();
      for (const material of sailMaterials) material.dispose();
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
        const solidMaterial = slotMaterials.solidMaterials[slotIndex]!;
        const sailMaterial = slotMaterials.sailMaterials[slotIndex]!;
        const depthPrepass = slotMaterials.depthPrepass;
        return (
          <group
            key={slotIndex}
            name={`GhostVesselSlot-${slotIndex}`}
            visible={false}
            ref={(el) => {
              slotsRef.current[slotIndex]!.root = el;
            }}
          >
            {/* Depth-only outer shell pass prevents hollow interior wall bleed-through from astern. */}
            <mesh geometry={geom.hull} material={depthPrepass} renderOrder={3} />
            <mesh geometry={geom.deck} material={depthPrepass} renderOrder={3} />
            <mesh geometry={geom.sternCap} material={depthPrepass} renderOrder={3} />
            <mesh geometry={geom.coachroof} material={depthPrepass} renderOrder={3} />

            {/* Outer holographic Fresnel shell */}
            <mesh geometry={geom.hull} material={solidMaterial} renderOrder={4} />
            <mesh geometry={geom.deck} material={solidMaterial} renderOrder={4} />
            <mesh geometry={geom.sternCap} material={solidMaterial} renderOrder={4} />
            <mesh geometry={geom.coachroof} material={solidMaterial} renderOrder={4} />
            <group
              position={[...PROCEDURAL_RIG.rudderPivot]}
              ref={(el) => {
                slotsRef.current[slotIndex]!.rudderPivot = el;
              }}
            >
              <mesh geometry={geom.rudder} material={solidMaterial} renderOrder={4} />
            </group>
            <group position={[...PROCEDURAL_RIG.mastGroup]}>
              <mesh geometry={geom.mast} material={solidMaterial} renderOrder={4} />
              <group
                position={[...PROCEDURAL_RIG.boomPivot]}
                ref={(el) => {
                  slotsRef.current[slotIndex]!.boomPivot = el;
                }}
              >
                <mesh geometry={geom.boom} material={solidMaterial} renderOrder={4} />
                <mesh geometry={geom.mainSail} material={sailMaterial} renderOrder={4} />
              </group>
              <group
                position={[...PROCEDURAL_RIG.forestayPivot]}
                ref={(el) => {
                  slotsRef.current[slotIndex]!.forestayPivot = el;
                }}
              >
                <mesh
                  geometry={geom.jibSail}
                  material={sailMaterial}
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
