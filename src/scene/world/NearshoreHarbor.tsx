import {
  Color,
  DataTexture,
  MeshStandardMaterial,
  RepeatWrapping,
  SRGBColorSpace,
  ShaderMaterial,
  type Texture,
} from "three";
import type { HarborObstacleSpec } from "@/contracts";
import { shouldRenderHarborObstacles } from "@/domain";
import { useAppStore } from "@/store";
import { WAVE_GLSL, oceanWaves } from "../ocean/waveUniforms";
import { SKY_GLSL, atmosphereUniforms, getWeatherAtmosphere } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";

/** Deterministic PRNG for procedural stone/timber surface micro-variation. */
function hash2d(x: number, y: number, seed: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function createStoneTexture(): Texture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const coarse = hash2d(Math.floor(x / 4), Math.floor(y / 4), 1);
      const fine = hash2d(x, y, 2);
      const grain = 0.65 * coarse + 0.35 * fine;
      const base = Math.round(92 + grain * 58);
      const idx = (y * size + x) * 4;
      data[idx] = Math.min(255, base + 4);
      data[idx + 1] = Math.min(255, base + 1);
      data[idx + 2] = Math.max(0, base - 6);
      data[idx + 3] = 255;
    }
  }
  const texture = new DataTexture(data, size, size);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(6, 2);
  texture.needsUpdate = true;
  return texture;
}

function createTimberTexture(): Texture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const plank = Math.floor(y / 8);
    const seam = y % 8 === 0;
    const plankTone = hash2d(plank, 3, 7);
    for (let x = 0; x < size; x++) {
      const fiber = hash2d(Math.floor(x / 2), y, 11);
      const scale = seam ? 0.42 : 0.78 + 0.22 * plankTone + 0.1 * (fiber - 0.5);
      const idx = (y * size + x) * 4;
      data[idx] = Math.min(255, Math.round(148 * scale));
      data[idx + 1] = Math.min(255, Math.round(118 * scale));
      data[idx + 2] = Math.min(255, Math.round(88 * scale));
      data[idx + 3] = 255;
    }
  }
  const texture = new DataTexture(data, size, size);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(4, 4);
  texture.needsUpdate = true;
  return texture;
}

const FOAM_SKIRT_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorld;
${WAVE_GLSL}
void main() {
  vUv = uv;
  vec4 world = modelMatrix * vec4(position, 1.0);
  world.y = waveElevation(world.xz - uWaveCenter) + 0.08;
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FOAM_SKIRT_FRAGMENT = /* glsl */ `
uniform float uTime;
varying vec2 vUv;
varying vec3 vWorld;
${SKY_GLSL}
void main() {
  vec2 edge = abs(vUv - 0.5) * 2.0;
  float distToOuter = max(edge.x, edge.y);
  float collar = smoothstep(0.62, 0.84, distToOuter) * (1.0 - smoothstep(0.86, 1.0, distToOuter));
  float ripple = 0.65 + 0.35 * sin(vWorld.x * 1.7 + vWorld.z * 1.3 - uTime * 2.1);
  float alpha = collar * ripple * 0.45;
  vec3 foam = 0.75 * (skyIrradiance(vec3(0.0, 1.0, 0.0)) + SUN_TINT * 0.25);
  vec3 toEye = cameraPosition - vWorld;
  float d = max(length(toEye), 1e-4);
  gl_FragColor = vec4(applyHaze(foam, toEye / d, d), alpha);
}
`;

function createHarborMaterials() {
  const stoneTex = createStoneTexture();
  const timberTex = createTimberTexture();
  const stoneArmor = new MeshStandardMaterial({
    map: stoneTex,
    roughness: 0.92,
    metalness: 0.04,
  });
  const wetStone = new MeshStandardMaterial({
    color: new Color("#364147"),
    roughness: 0.55,
    metalness: 0.08,
  });
  const concreteCap = new MeshStandardMaterial({
    color: new Color("#b8bec2"),
    roughness: 0.84,
    metalness: 0.05,
  });
  const timberDeck = new MeshStandardMaterial({
    map: timberTex,
    roughness: 0.82,
    metalness: 0.02,
  });
  const rubberFender = new MeshStandardMaterial({
    color: new Color("#1c2228"),
    roughness: 0.78,
    metalness: 0.08,
  });
  const steelBollard = new MeshStandardMaterial({
    color: new Color("#cfd8df"),
    roughness: 0.32,
    metalness: 0.82,
  });
  const postColumn = new MeshStandardMaterial({
    color: new Color("#d9dfe4"),
    roughness: 0.58,
    metalness: 0.15,
  });
  const beaconRed = new MeshStandardMaterial({
    color: new Color("#ef4444"),
    emissive: new Color("#ef4444"),
    emissiveIntensity: 0.9,
    roughness: 0.25,
  });
  const beaconGreen = new MeshStandardMaterial({
    color: new Color("#22c55e"),
    emissive: new Color("#22c55e"),
    emissiveIntensity: 0.9,
    roughness: 0.25,
  });
  const beaconWhite = new MeshStandardMaterial({
    color: new Color("#f8fafc"),
    emissive: new Color("#e2e8f0"),
    emissiveIntensity: 0.85,
    roughness: 0.25,
  });
  const foamSkirt = new ShaderMaterial({
    uniforms: { ...oceanWaves.uniforms, ...atmosphereUniforms.uniforms },
    vertexShader: FOAM_SKIRT_VERTEX,
    fragmentShader: FOAM_SKIRT_FRAGMENT,
    transparent: true,
    depthWrite: false,
  });

  const disposables = [
    stoneTex,
    timberTex,
    stoneArmor,
    wetStone,
    concreteCap,
    timberDeck,
    rubberFender,
    steelBollard,
    postColumn,
    beaconRed,
    beaconGreen,
    beaconWhite,
    foamSkirt,
  ];
  return {
    stoneArmor,
    wetStone,
    concreteCap,
    timberDeck,
    rubberFender,
    steelBollard,
    postColumn,
    beaconRed,
    beaconGreen,
    beaconWhite,
    foamSkirt,
    dispose() {
      for (const item of disposables) item.dispose();
    },
  };
}

type HarborMaterials = ReturnType<typeof createHarborMaterials>;

function BreakwaterStructure({
  obstacle,
  materials,
}: {
  readonly obstacle: HarborObstacleSpec;
  readonly materials: HarborMaterials;
}) {
  const width = obstacle.halfWidthM * 2;
  const length = obstacle.halfLengthM * 2;
  const height = obstacle.heightM;
  const capHeight = Math.min(0.45, height * 0.14);
  const bodyHeight = Math.max(0.5, height - capHeight);
  const topY = obstacle.center.y + height * 0.5;
  const wetBandY = -obstacle.center.y;

  return (
    <group
      name={`harbor-breakwater-${obstacle.id}`}
      position={[obstacle.center.x, obstacle.center.y, obstacle.center.z]}
      rotation={[0, -obstacle.yawRad, 0]}
    >
      {/* Main stone armor core matching collider footprint 1:1 */}
      <mesh
        position={[0, -capHeight * 0.5, 0]}
        material={materials.stoneArmor}
        castShadow
        receiveShadow
      >
        <boxGeometry args={[width, bodyHeight, length]} />
      </mesh>
      {/* Wet tidal splash band right around waterline */}
      <mesh position={[0, wetBandY, 0]} material={materials.wetStone} receiveShadow>
        <boxGeometry args={[width + 0.14, 0.85, length + 0.14]} />
      </mesh>
      {/* Concrete crown walkway cap */}
      <mesh
        position={[0, topY - obstacle.center.y - capHeight * 0.5, 0]}
        material={materials.concreteCap}
        castShadow
        receiveShadow
      >
        <boxGeometry args={[width + 0.25, capHeight, length + 0.25]} />
      </mesh>
      {/* Subtle animated water-line foam skirt */}
      <mesh
        position={[0, wetBandY, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        material={materials.foamSkirt}
        renderOrder={1}
      >
        <planeGeometry args={[width + 4.4, length + 4.4, 8, 8]} />
      </mesh>
    </group>
  );
}

function PierDockStructure({
  obstacle,
  materials,
}: {
  readonly obstacle: HarborObstacleSpec;
  readonly materials: HarborMaterials;
}) {
  const width = obstacle.halfWidthM * 2;
  const length = obstacle.halfLengthM * 2;
  const height = obstacle.heightM;
  const deckThick = 0.22;
  const pontoonHeight = Math.max(0.4, height - deckThick);
  const topLocalY = height * 0.5;
  const wetBandY = -obstacle.center.y;

  // Space rubber fenders and stainless bollards along the longer horizontal axis.
  const alongZ = length >= width;
  const span = alongZ ? length : width;
  const across = alongZ ? width : length;
  const spacing = 5.5;
  const count = Math.max(2, Math.min(10, Math.floor(span / spacing) + 1));
  const offsets = Array.from({ length: count }, (_, i) => {
    const t = count === 1 ? 0 : i / (count - 1) - 0.5;
    return t * Math.max(1, span - 2.2);
  });

  return (
    <group
      name={`harbor-dock-${obstacle.id}`}
      position={[obstacle.center.x, obstacle.center.y, obstacle.center.z]}
      rotation={[0, -obstacle.yawRad, 0]}
    >
      {/* Concrete floating pontoon base */}
      <mesh
        position={[0, -deckThick * 0.5, 0]}
        material={materials.concreteCap}
        castShadow
        receiveShadow
      >
        <boxGeometry args={[width, pontoonHeight, length]} />
      </mesh>
      {/* Weathered timber plank deck */}
      <mesh
        position={[0, topLocalY - deckThick * 0.5, 0]}
        material={materials.timberDeck}
        castShadow
        receiveShadow
      >
        <boxGeometry args={[width + 0.08, deckThick, length + 0.08]} />
      </mesh>
      {/* Dark rubber fenders + stainless steel bollards along both berthing faces */}
      {offsets.map((offset, idx) => {
        const fenderY = Math.min(topLocalY - 0.25, wetBandY + 0.45);
        const bollardY = topLocalY + 0.2;
        const sideOffset = across * 0.5 + 0.09;
        const bollardInset = Math.max(0.25, across * 0.5 - 0.42);
        return (
          <group key={idx}>
            {([-1, 1] as const).map((side) => {
              const fx = alongZ ? side * sideOffset : offset;
              const fz = alongZ ? offset : side * sideOffset;
              const bx = alongZ ? side * bollardInset : offset;
              const bz = alongZ ? offset : side * bollardInset;
              return (
                <group key={side}>
                  <mesh position={[fx, fenderY, fz]} material={materials.rubberFender} castShadow>
                    <cylinderGeometry args={[0.16, 0.16, 0.85, 10]} />
                  </mesh>
                  <mesh position={[bx, bollardY, bz]} material={materials.steelBollard} castShadow>
                    <cylinderGeometry args={[0.1, 0.13, 0.4, 10]} />
                  </mesh>
                </group>
              );
            })}
          </group>
        );
      })}
      {/* Subtle water-line foam skirt */}
      <mesh
        position={[0, wetBandY, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        material={materials.foamSkirt}
        renderOrder={1}
      >
        <planeGeometry args={[width + 3.2, length + 3.2, 6, 6]} />
      </mesh>
    </group>
  );
}

function ChannelPostStructure({
  obstacle,
  materials,
  nightBoost,
}: {
  readonly obstacle: HarborObstacleSpec;
  readonly materials: HarborMaterials;
  readonly nightBoost: number;
}) {
  const radius = Math.max(0.35, Math.min(obstacle.halfWidthM, obstacle.halfLengthM));
  const height = Math.max(2.5, obstacle.heightM);
  const lanternMat =
    obstacle.beaconColor === "red"
      ? materials.beaconRed
      : obstacle.beaconColor === "green"
        ? materials.beaconGreen
        : materials.beaconWhite;
  const beaconLightColor =
    obstacle.beaconColor === "red"
      ? "#ff3333"
      : obstacle.beaconColor === "green"
        ? "#22ff77"
        : "#fff8e6";

  return (
    <group
      name={`harbor-beacon-${obstacle.id}`}
      position={[obstacle.center.x, obstacle.center.y, obstacle.center.z]}
      rotation={[0, -obstacle.yawRad, 0]}
    >
      {/* Pedestal piling */}
      <mesh position={[0, -height * 0.15, 0]} material={materials.wetStone} castShadow>
        <cylinderGeometry args={[radius * 0.9, radius * 1.05, height * 0.7, 14]} />
      </mesh>
      {/* Daymark beacon tower */}
      <mesh position={[0, height * 0.25, 0]} material={materials.postColumn} castShadow>
        <cylinderGeometry args={[radius * 0.48, radius * 0.65, height * 0.5, 14]} />
      </mesh>
      {/* Emissive lateral navigation lantern */}
      <mesh position={[0, height * 0.5 + 0.3, 0]} material={lanternMat}>
        <cylinderGeometry args={[radius * 0.42, radius * 0.42, 0.55, 12]} />
      </mesh>
      {nightBoost > 0 && (
        <pointLight
          position={[0, height * 0.5 + 0.65, 0]}
          color={beaconLightColor}
          intensity={5.5 * nightBoost}
          distance={36}
          decay={2}
        />
      )}
    </group>
  );
}

/**
 * Renders procedural PBR nearshore harbor structures (stone breakwaters, timber-concrete floating
 * piers with fenders & bollards, and channel beacons) 1:1 from `activeCourse.obstacles`,
 * whenever `shouldRenderHarborObstacles` allows it.
 */
export function NearshoreHarbor() {
  const mode = useAppStore((state) => state.mode);
  const course = useAppStore((state) => state.activeCourse);
  const activeDatasetMeta = useAppStore((state) => state.activeDatasetMeta);
  const weather = useAppStore((state) => state.weatherPreset);
  const materials = useDisposable(createHarborMaterials);

  if (!shouldRenderHarborObstacles({ mode, course, activeDatasetMeta })) return null;
  const nightBoost = getWeatherAtmosphere(weather).navLightStrength;

  return (
    <group name="NearshoreHarborRoot">
      {course.obstacles.map((obstacle) => {
        if (obstacle.kind === "breakwater") {
          return (
            <BreakwaterStructure key={obstacle.id} obstacle={obstacle} materials={materials} />
          );
        }
        if (obstacle.kind === "channel-post") {
          return (
            <ChannelPostStructure
              key={obstacle.id}
              obstacle={obstacle}
              materials={materials}
              nightBoost={nightBoost}
            />
          );
        }
        return <PierDockStructure key={obstacle.id} obstacle={obstacle} materials={materials} />;
      })}
    </group>
  );
}
