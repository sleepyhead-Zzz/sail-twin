import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  MathUtils,
  PlaneGeometry,
  ShaderMaterial,
  Vector3,
  type Group,
} from "three";
import { DEG_TO_RAD } from "@/contracts";
import { headingToForwardXZ } from "@/domain";
import { telemetryChannel } from "@/store";
import { SKY_GLSL, atmosphereUniforms } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";

/** Every landform is rooted this far under the mean sea level. */
const SKIRT_Y_M = -8;
/** Every course fits inside this range; beyond it the coast backs away from the boat. */
const COAST_FIXED_RANGE_M = 600;

const ROCK = new Color("#8f8472");
const SCRUB = new Color("#4d5a41");
const HEATH = new Color("#626550");
const WHITEWASH = new Color("#bab6ab");
const IRON = new Color("#2c3236");

interface Landform {
  /** Bearings clockwise from north, so those in the northwest are negative. */
  readonly startRad: number;
  readonly endRad: number;
  /** Span over which each end sinks into the sea. */
  readonly taperRad: readonly [start: number, end: number];
  readonly columns: number;
  readonly shoreRadiusM: number;
  readonly crestRadiusM: number;
  readonly peakM: number;
  /** Fraction of the peak that the deepest saddles cut away. */
  readonly saddleDepth: number;
  /** Width of the hills, relative to those of the mainland. */
  readonly hillScale: number;
  readonly seed: number;
}

const NORTHEAST_HEADLAND: Landform = {
  startRad: 24 * DEG_TO_RAD,
  endRad: 70 * DEG_TO_RAD,
  taperRad: [15 * DEG_TO_RAD, 30 * DEG_TO_RAD],
  columns: 28,
  shoreRadiusM: 872,
  crestRadiusM: 938,
  peakM: 70,
  saddleDepth: 0.42,
  hillScale: 1,
  seed: 6.05,
};

function island(
  startDeg: number,
  endDeg: number,
  shoreRadiusM: number,
  peakM: number,
  seed: number,
) {
  const spanRad = (endDeg - startDeg) * DEG_TO_RAD;
  return {
    startRad: startDeg * DEG_TO_RAD,
    endRad: endDeg * DEG_TO_RAD,
    // The two ends meet, so an island is all slope with no plateau.
    taperRad: [0.42 * spanRad, 0.58 * spanRad],
    columns: 14,
    shoreRadiusM,
    crestRadiusM: shoreRadiusM + 42,
    peakM,
    saddleDepth: 0.66,
    hillScale: 0.25,
    seed,
  } satisfies Landform;
}

function mainland(startDeg: number, endDeg: number, columns: number, seed: number) {
  return {
    startRad: startDeg * DEG_TO_RAD,
    endRad: endDeg * DEG_TO_RAD,
    taperRad: [20 * DEG_TO_RAD, 18 * DEG_TO_RAD],
    columns,
    shoreRadiusM: 1010,
    crestRadiusM: 1112,
    peakM: 72,
    saddleDepth: 0.42,
    hillScale: 1,
    seed,
  } satisfies Landform;
}

/**
 * Nearest first, so each landform's depth hides whatever lies hazier behind it. Two far ranges leave
 * a gap of open water for the island chain in the northwest. The arc stops short of the golden-hour
 * sun (112 degrees) and the dusk moon (225 degrees), which keep an unbroken glitter path at sea.
 */
const LANDFORMS: readonly Landform[] = [
  island(-35, -24, 868, 46, 3.5),
  NORTHEAST_HEADLAND,
  island(-60, -46, 884, 50, 2.1),
  island(-21.5, -15, 912, 38, 4.9),
  island(-44, -37, 960, 44, 2.8),
  mainland(-14, 98, 64, 4.6),
  mainland(-122, -64, 34, 9.7),
];

/** Cross-section from the seabed, over the shore cliff, up to the crest. The far side never shows. */
const SLOPE_ROWS = [
  { depth: 0, rise: 0, spur: 0, albedo: ROCK },
  { depth: 0.14, rise: 0.3, spur: 0.12, albedo: ROCK },
  { depth: 0.56, rise: 0.72, spur: 0.32, albedo: SCRUB },
  { depth: 1, rise: 1, spur: 0, albedo: HEATH },
] as const;

/** Radius and height above the ground, from the buried foot over the lantern room to the cap. */
const TOWER_ROWS = [
  { radiusM: 2.8, heightM: -4, albedo: WHITEWASH },
  { radiusM: 1.9, heightM: 10, albedo: WHITEWASH },
  { radiusM: 2.2, heightM: 10.2, albedo: IRON },
  { radiusM: 1.4, heightM: 13, albedo: IRON },
  { radiusM: 0, heightM: 14.5, albedo: IRON },
] as const;
const TOWER_SIDES = 6;
const LANTERN_HEIGHT_M = 11.5;
const LIGHTHOUSE_BEARING_RAD = 42 * DEG_TO_RAD;

/** Sharp summits over broad saddles that sink under water at both ends of the landform. */
function crestElevationM(land: Landform, bearingRad: number): number {
  const { startRad, endRad, taperRad, peakM, saddleDepth, hillScale, seed } = land;
  const ridge = (frequency: number, phase: number) =>
    1 - Math.abs(Math.sin((frequency / hillScale) * bearingRad + phase));
  const hills =
    0.48 * ridge(4.5, seed) + 0.33 * ridge(11, 2.3 * seed) + 0.19 * ridge(27, 4.7 * seed);
  const relief = 1 - saddleDepth * (1 - hills);
  const taper =
    MathUtils.smoothstep(bearingRad - startRad, 0, taperRad[0]) *
    MathUtils.smoothstep(endRad - bearingRad, 0, taperRad[1]);
  return MathUtils.lerp(SKIRT_Y_M, peakM * relief, taper);
}

const LIGHTHOUSE_GROUND = new Vector3(
  headingToForwardXZ(LIGHTHOUSE_BEARING_RAD).x * NORTHEAST_HEADLAND.crestRadiusM,
  crestElevationM(NORTHEAST_HEADLAND, LIGHTHOUSE_BEARING_RAD),
  headingToForwardXZ(LIGHTHOUSE_BEARING_RAD).z * NORTHEAST_HEADLAND.crestRadiusM,
);

/** Centre of the lantern that crowns the northeast headland. */
export const DISTANT_LIGHTHOUSE_POS = LIGHTHOUSE_GROUND.clone().setY(
  LIGHTHOUSE_GROUND.y + LANTERN_HEIGHT_M,
);

/** Mainland ridge, islands, headland and lighthouse tower as one mesh around the world origin. */
export function buildDistantCoastlineGeometry(): BufferGeometry {
  const positions: number[] = [];
  const albedos: number[] = [];
  const indices: number[] = [];

  const pushVertex = (x: number, y: number, z: number, albedo: Color) => {
    positions.push(x, y, z);
    albedos.push(albedo.r, albedo.g, albedo.b);
  };
  /** Triangulates the latest `columns + 1` runs of `rows` vertices, laid out left to right, bottom up. */
  const pushFaces = (columns: number, rows: number) => {
    const first = positions.length / 3 - (columns + 1) * rows;
    for (let column = 0; column < columns; column++) {
      for (let row = 0; row < rows - 1; row++) {
        const left = first + column * rows + row;
        const right = left + rows;
        indices.push(left, right, right + 1, left, right + 1, left + 1);
      }
    }
  };

  for (const land of LANDFORMS) {
    for (let column = 0; column <= land.columns; column++) {
      const bearingRad = MathUtils.lerp(land.startRad, land.endRad, column / land.columns);
      const { x, z } = headingToForwardXZ(bearingRad);
      const crestM = crestElevationM(land, bearingRad);
      const spur = Math.sin(38 * bearingRad + 3 * land.seed);
      for (const row of SLOPE_ROWS) {
        const depth = row.depth + row.spur * spur;
        const radiusM = MathUtils.lerp(land.shoreRadiusM, land.crestRadiusM, depth);
        pushVertex(
          x * radiusM,
          MathUtils.lerp(SKIRT_Y_M, crestM, row.rise),
          z * radiusM,
          row.albedo,
        );
      }
    }
    pushFaces(land.columns, SLOPE_ROWS.length);
  }

  for (let side = 0; side <= TOWER_SIDES; side++) {
    const { x, z } = headingToForwardXZ((-2 * Math.PI * side) / TOWER_SIDES);
    for (const { radiusM, heightM, albedo } of TOWER_ROWS) {
      pushVertex(
        LIGHTHOUSE_GROUND.x + x * radiusM,
        LIGHTHOUSE_GROUND.y + heightM,
        LIGHTHOUSE_GROUND.z + z * radiusM,
        albedo,
      );
    }
  }
  pushFaces(TOWER_SIDES, TOWER_ROWS.length);

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("aAlbedo", new Float32BufferAttribute(albedos, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** Beacon level in [0, 1]: dark by day, fully lit at night, dimmer under a daytime storm. */
export function computeDistantBeaconStrength(nightMix: number, overcast: number): number {
  const night = MathUtils.smoothstep(nightMix, 0.25, 0.85);
  const storm = 0.6 * MathUtils.smoothstep(overcast, 0.5, 0.85);
  return Math.max(night, storm);
}

/**
 * Fraction of the boat's own offset to add to the coast's. Live and imported tracks run for
 * kilometres, and have no collision to stop them, so the coast must never let a boat reach it.
 */
export function computeCoastRetreat(boatX: number, boatZ: number): number {
  const rangeM = Math.hypot(boatX, boatZ);
  return rangeM > COAST_FIXED_RANGE_M ? 1 - COAST_FIXED_RANGE_M / rangeM : 0;
}

const BEACON_SWEEP_RAD_PER_SEC = (2 * Math.PI) / 12;
const BEAM_LENGTH_M = 380;
const BEAM_END_RADIUS_M = 17;
const GLOW_RADIUS_M = 26;

/** Sea haze thins with height, so the shore dissolves like the water before it and summits stand clear. */
const COAST_GLSL = /* glsl */ `
${SKY_GLSL}
/** Equivalent distance through haze at sea level, for a haze scale height of 16 m. */
float mistDistance(float dist, float height) {
  float lift = max(height / 16.0, 1e-3);
  return dist * (1.0 - exp(-lift)) / lift;
}

/** Haze scatters lamplight forward, so a glow carries farther than a direct view does. */
float lampThroughMist(float dist, float height) {
  float haze = uFogDensity * mistDistance(dist, height);
  return exp(-0.5 * haze * haze);
}
`;

/** Holds the coast just inside the far plane, so sailing away fades it instead of slicing it off. */
const PROJECT_GLSL = /* glsl */ `
vec4 projectCoast(vec4 eye) {
  vec4 clip = projectionMatrix * eye;
  clip.z = min(clip.z, clip.w * 0.999999);
  return clip;
}
`;

const LAMP_GLSL = "const vec3 LAMP = vec3(1.0, 0.84, 0.58);";

const LAND_VERTEX = /* glsl */ `
attribute vec3 aAlbedo;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vAlbedo;
${PROJECT_GLSL}
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vNormal = normal;
  vAlbedo = aAlbedo;
  gl_Position = projectCoast(viewMatrix * world);
}
`;

const LAND_FRAGMENT = /* glsl */ `
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vAlbedo;
${COAST_GLSL}
void main() {
  vec3 normal = normalize(vNormal);
  vec3 toEye = cameraPosition - vWorld;
  float dist = length(toEye);
  vec3 sun = SUN_TINT * (uSunIntensity / 3.14159265) * max(dot(normal, SUN_DIR), 0.0);
  vec3 color = vAlbedo * (sun + skyIrradiance(normal));
  float mist = mistDistance(dist, vWorld.y);
  // applyHaze fades to the pale horizon, which is right along the shore. Behind the summits the sky
  // may be dark cloud, so whatever haze hides up there is left for the real sky to show through.
  float hidden = 1.0 - exp(-pow(uFogDensity * mist, 2.0));
  float alpha = 1.0 - hidden * smoothstep(0.0, 24.0, vWorld.y);
  gl_FragColor = vec4(applyHaze(color, toEye / dist, mist), alpha);
}
`;

const BEAM_VERTEX = /* glsl */ `
varying vec3 vWorld;
varying vec3 vNormal;
varying float vAlong;
${PROJECT_GLSL}
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vNormal = mat3(modelMatrix) * normal;
  vAlong = uv.y;
  gl_Position = projectCoast(viewMatrix * world);
}
`;

const BEAM_FRAGMENT = /* glsl */ `
uniform float uBeacon;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vAlong;
${COAST_GLSL}
${LAMP_GLSL}
void main() {
  vec3 toEye = cameraPosition - vWorld;
  float dist = length(toEye);
  // Lit haze is deepest along the beam's axis and thins to nothing at its edges.
  float depth = abs(dot(normalize(vNormal), toEye / dist));
  float reach = 1.0 - vAlong;
  float level = 0.16 * uBeacon * depth * depth * reach * reach * lampThroughMist(dist, vWorld.y);
  gl_FragColor = vec4(LAMP * level, 1.0);
}
`;

const GLOW_VERTEX = /* glsl */ `
uniform float uBeacon;
varying vec2 vDisc;
varying float vLevel;
${COAST_GLSL}
${PROJECT_GLSL}
void main() {
  vDisc = uv * 2.0 - 1.0;
  vec3 lantern = modelMatrix[3].xyz;
  vec3 toEye = cameraPosition - lantern;
  // The lens flashes whenever the beam, along local +Z, sweeps across the viewer.
  float aim = dot(normalize(modelMatrix[2].xz), normalize(toEye.xz));
  float flash = 0.25 + 0.75 * pow(max(aim, 0.0), 90.0);
  vLevel = uBeacon * flash * lampThroughMist(length(toEye), lantern.y);
  // A billboard, pulled towards the viewer to clear the summit it stands on.
  vec4 eye = viewMatrix * vec4(lantern, 1.0) + vec4(position.xy, 40.0, 0.0);
  gl_Position = projectCoast(eye);
}
`;

const GLOW_FRAGMENT = /* glsl */ `
varying vec2 vDisc;
varying float vLevel;
${LAMP_GLSL}
void main() {
  float r = length(vDisc);
  float lens = 1.0 - smoothstep(0.02, 0.09, r);
  float halo = pow(max(1.0 - r, 0.0), 4.0);
  gl_FragColor = vec4(LAMP * vLevel * (5.0 * lens + 0.5 * halo), 1.0);
}
`;

function createCoastAssets() {
  const uBeacon = { value: 0 };
  const lightProps = {
    uniforms: { ...atmosphereUniforms.uniforms, uBeacon },
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  };
  const landGeometry = buildDistantCoastlineGeometry();
  const landMaterial = new ShaderMaterial({
    uniforms: { ...atmosphereUniforms.uniforms },
    vertexShader: LAND_VERTEX,
    fragmentShader: LAND_FRAGMENT,
    transparent: true,
  });
  // The cone opens along +Z from the lantern, with uv.y running from the lamp to its far end.
  const beamGeometry = new CylinderGeometry(BEAM_END_RADIUS_M, 1.2, BEAM_LENGTH_M, 16, 1, true)
    .rotateX(Math.PI / 2)
    .translate(0, 0, BEAM_LENGTH_M / 2);
  const beamMaterial = new ShaderMaterial({
    ...lightProps,
    vertexShader: BEAM_VERTEX,
    fragmentShader: BEAM_FRAGMENT,
  });
  const glowGeometry = new PlaneGeometry(2 * GLOW_RADIUS_M, 2 * GLOW_RADIUS_M);
  const glowMaterial = new ShaderMaterial({
    ...lightProps,
    vertexShader: GLOW_VERTEX,
    fragmentShader: GLOW_FRAGMENT,
  });
  const all = [landGeometry, landMaterial, beamGeometry, beamMaterial, glowGeometry, glowMaterial];
  return {
    landGeometry,
    landMaterial,
    beamGeometry,
    beamMaterial,
    glowGeometry,
    glowMaterial,
    setBeaconStrength(strength: number) {
      uBeacon.value = strength;
    },
    dispose() {
      for (const item of all) item.dispose();
    },
  };
}

/** Hazy headlands and islands around the northern horizon, with a lighthouse that wakes after dark. */
export function DistantCoastline() {
  const coastRef = useRef<Group>(null);
  const beaconRef = useRef<Group>(null);
  const assets = useDisposable(createCoastAssets);

  useFrame((_, delta) => {
    const coast = coastRef.current;
    const beacon = beaconRef.current;
    if (!coast || !beacon) return;
    const { x, z } = telemetryChannel.getLiveFrame();
    const retreat = computeCoastRetreat(x, z);
    coast.position.set(x * retreat, 0, z * retreat);

    const { uNightMix, uOvercast } = atmosphereUniforms.uniforms;
    const strength = computeDistantBeaconStrength(uNightMix.value, uOvercast.value);
    assets.setBeaconStrength(strength);
    beacon.visible = strength > 0;
    beacon.rotation.y = (beacon.rotation.y + delta * BEACON_SWEEP_RAD_PER_SEC) % (2 * Math.PI);
  });

  return (
    <group ref={coastRef} name="DistantCoastlineRoot">
      {/* Blends over the opaque sky and sea before any other see-through effect is drawn. */}
      <mesh geometry={assets.landGeometry} material={assets.landMaterial} renderOrder={-1} />
      <group ref={beaconRef} name="DistantLighthouseBeacon" position={DISTANT_LIGHTHOUSE_POS}>
        <mesh geometry={assets.beamGeometry} material={assets.beamMaterial} />
        <mesh geometry={assets.glowGeometry} material={assets.glowMaterial} />
      </group>
    </group>
  );
}
