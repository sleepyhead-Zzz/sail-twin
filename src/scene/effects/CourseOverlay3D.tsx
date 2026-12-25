import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  ShaderMaterial,
} from "three";
import type { CourseGateSpec, CourseMarkSpec, Vec2, VesselProfileId } from "@/contracts";
import { computeOptimalVmgAngles, getVesselProfile, normalizeAngle2Pi } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { WAVE_GLSL, oceanWaves } from "../ocean/waveUniforms";
import { atmosphereUniforms } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";

const GATE_SEGMENTS = 24;
const GATE_HALF_WIDTH_M = 0.55;
const LAYLINE_SEGMENTS = 28;
const LAYLINE_HALF_WIDTH_M = 0.35;
const LAYLINE_LENGTH_M = 220;
const RING_SEGMENTS = 48;

const WATER_OVERLAY_VERTEX = /* glsl */ `
attribute float aAlong;
uniform float uLift;
varying float vAlong;
varying float vDistance;
${WAVE_GLSL}
void main() {
  vAlong = aAlong;
  float y = waveElevation(position.xz - uWaveCenter) + uLift;
  vec4 eye = viewMatrix * vec4(position.x, y, position.z, 1.0);
  vDistance = length(eye.xyz);
  gl_Position = projectionMatrix * eye;
}
`;

const WATER_OVERLAY_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uDashScale;
uniform float uPulseSpeed;
uniform float uTime;
uniform float uFogDensity;
varying float vAlong;
varying float vDistance;
void main() {
  float dash = uDashScale > 0.0
    ? smoothstep(0.32, 0.48, fract(vAlong * uDashScale - uTime * 0.25))
    : 1.0;
  float pulse = uPulseSpeed > 0.0 ? (0.68 + 0.32 * sin(uTime * uPulseSpeed)) : 1.0;
  float edgeFade = uDashScale > 0.0 ? (1.0 - smoothstep(0.75, 1.0, vAlong)) : 1.0;
  float haze = exp(-pow(uFogDensity * vDistance, 2.0));
  gl_FragColor = vec4(uColor, uOpacity * dash * pulse * edgeFade * haze);
  #include <colorspace_fragment>
}
`;

function createWaterOverlayMaterial(
  color: string,
  opacity: number,
  lift: number,
  dashScale = 0,
  pulseSpeed = 0,
): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      ...oceanWaves.uniforms,
      uFogDensity: atmosphereUniforms.uniforms.uFogDensity,
      uColor: { value: new Color(color) },
      uOpacity: { value: opacity },
      uLift: { value: lift },
      uDashScale: { value: dashScale },
      uPulseSpeed: { value: pulseSpeed },
    },
    vertexShader: WATER_OVERLAY_VERTEX,
    fragmentShader: WATER_OVERLAY_FRAGMENT,
    side: DoubleSide,
    transparent: true,
    depthWrite: false,
  });
}

function createRibbonGeometry(segments: number): BufferGeometry {
  const vertexCount = (segments + 1) * 2;
  const positions = new Float32Array(vertexCount * 3);
  const along = new Float32Array(vertexCount);
  const indices: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    along[i * 2] = t;
    along[i * 2 + 1] = t;
    if (i < segments) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new BufferGeometry();
  const posAttr = new BufferAttribute(positions, 3);
  posAttr.setUsage(DynamicDrawUsage);
  geometry.setAttribute("position", posAttr);
  geometry.setAttribute("aAlong", new BufferAttribute(along, 1));
  geometry.setIndex(indices);
  return geometry;
}

function writeRibbonSegment(
  geometry: BufferGeometry,
  segments: number,
  from: Vec2,
  to: Vec2,
  halfWidthM: number,
): void {
  const pos = geometry.getAttribute("position") as BufferAttribute;
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const len = Math.hypot(dx, dz);
  const sideX = len > 1e-6 ? (-dz / len) * halfWidthM : halfWidthM;
  const sideZ = len > 1e-6 ? (dx / len) * halfWidthM : 0;

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const cx = from.x + dx * t;
    const cz = from.z + dz * t;
    pos.setXYZ(i * 2, cx - sideX, 0, cz - sideZ);
    pos.setXYZ(i * 2 + 1, cx + sideX, 0, cz + sideZ);
  }
  pos.needsUpdate = true;
}

function createRingGeometry(
  cx: number,
  cz: number,
  innerR: number,
  outerR: number,
): BufferGeometry {
  const vertexCount = (RING_SEGMENTS + 1) * 2;
  const positions = new Float32Array(vertexCount * 3);
  const along = new Float32Array(vertexCount);
  const indices: number[] = [];
  for (let i = 0; i <= RING_SEGMENTS; i++) {
    const t = i / RING_SEGMENTS;
    const angle = t * Math.PI * 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    positions[i * 6] = cx + cos * innerR;
    positions[i * 6 + 2] = cz + sin * innerR;
    positions[i * 6 + 3] = cx + cos * outerR;
    positions[i * 6 + 5] = cz + sin * outerR;
    along[i * 2] = t;
    along[i * 2 + 1] = t;
    if (i < RING_SEGMENTS) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aAlong", new BufferAttribute(along, 1));
  geometry.setIndex(indices);
  return geometry;
}

function GateRibbon({ gate, color }: { readonly gate: CourseGateSpec; readonly color: string }) {
  const bundle = useDisposable(() => {
    const line = createRibbonGeometry(GATE_SEGMENTS);
    writeRibbonSegment(line, GATE_SEGMENTS, gate.port, gate.starboard, GATE_HALF_WIDTH_M);
    const portPin = createRingGeometry(gate.port.x, gate.port.z, 0.85, 1.45);
    const stbdPin = createRingGeometry(gate.starboard.x, gate.starboard.z, 0.85, 1.45);
    const lineMat = createWaterOverlayMaterial(color, 0.62, 0.14, 0, 2.2);
    const portMat = createWaterOverlayMaterial("#fb7185", 0.72, 0.15, 0, 0);
    const stbdMat = createWaterOverlayMaterial("#34d399", 0.72, 0.15, 0, 0);
    return {
      line,
      portPin,
      stbdPin,
      lineMat,
      portMat,
      stbdMat,
      dispose() {
        for (const item of [line, portPin, stbdPin, lineMat, portMat, stbdMat]) item.dispose();
      },
    };
  }, [gate, color]);

  return (
    <group>
      <mesh
        geometry={bundle.line}
        material={bundle.lineMat}
        frustumCulled={false}
        renderOrder={2}
      />
      <mesh
        geometry={bundle.portPin}
        material={bundle.portMat}
        frustumCulled={false}
        renderOrder={2}
      />
      <mesh
        geometry={bundle.stbdPin}
        material={bundle.stbdMat}
        frustumCulled={false}
        renderOrder={2}
      />
    </group>
  );
}

function MarkTargetRings({ marks }: { readonly marks: readonly CourseMarkSpec[] }) {
  const bundle = useDisposable(() => {
    const primaryId = marks.find((m) => m.role === "windward")?.id ?? marks[0]?.id ?? "";
    const items = marks.map((mark) => {
      const isPrimary = mark.id === primaryId;
      const ringColor =
        mark.roundingSide === "port"
          ? "#fb7185"
          : mark.roundingSide === "starboard"
            ? "#34d399"
            : "#38bdf8";
      const innerR = mark.collisionRadiusM + (isPrimary ? 2.6 : 1.8);
      const outerR = innerR + (isPrimary ? 0.75 : 0.45);
      return {
        id: mark.id,
        geometry: createRingGeometry(mark.anchorX, mark.anchorZ, innerR, outerR),
        material: createWaterOverlayMaterial(
          ringColor,
          isPrimary ? 0.82 : 0.48,
          0.16,
          0,
          isPrimary ? 3.2 : 0,
        ),
      };
    });
    return {
      items,
      dispose() {
        for (const item of items) {
          item.geometry.dispose();
          item.material.dispose();
        }
      },
    };
  }, [marks]);

  return (
    <group>
      {bundle.items.map((item) => (
        <mesh
          key={item.id}
          geometry={item.geometry}
          material={item.material}
          frustumCulled={false}
          renderOrder={2}
        />
      ))}
    </group>
  );
}

interface MutableVec2 {
  x: number;
  z: number;
}

interface LaylineScratch {
  markId: string;
  markX: number;
  markZ: number;
  windDirRad: number;
  windSpeedMps: number;
  vesselId: VesselProfileId | "";
  readonly markPos: MutableVec2;
  readonly portTo: MutableVec2;
  readonly stbdTo: MutableVec2;
}

function createLaylineScratch(): LaylineScratch {
  return {
    markId: "",
    markX: Number.NaN,
    markZ: Number.NaN,
    windDirRad: Number.NaN,
    windSpeedMps: Number.NaN,
    vesselId: "",
    markPos: { x: 0, z: 0 },
    portTo: { x: 0, z: 0 },
    stbdTo: { x: 0, z: 0 },
  };
}

/** Computes port & starboard layline endpoints into pre-allocated scratch points (zero allocations). */
function writeLaylineEndpointsInto(
  markPos: Vec2,
  windDirRad: number,
  optimalTwaRad: number,
  lengthM: number,
  outPortTo: MutableVec2,
  outStbdTo: MutableVec2,
): void {
  const absTwa = Math.min(Math.PI, Math.max(0, Math.abs(optimalTwaRad)));
  const stbdBearing = normalizeAngle2Pi(normalizeAngle2Pi(windDirRad - absTwa) + Math.PI);
  const portBearing = normalizeAngle2Pi(normalizeAngle2Pi(windDirRad + absTwa) + Math.PI);
  outPortTo.x = markPos.x + lengthM * Math.sin(portBearing);
  outPortTo.z = markPos.z - lengthM * Math.cos(portBearing);
  outStbdTo.x = markPos.x + lengthM * Math.sin(stbdBearing);
  outStbdTo.z = markPos.z - lengthM * Math.cos(stbdBearing);
}

function WaterLaylines({ mark }: { readonly mark: CourseMarkSpec }) {
  const bundle = useDisposable(() => {
    const portGeom = createRibbonGeometry(LAYLINE_SEGMENTS);
    const stbdGeom = createRibbonGeometry(LAYLINE_SEGMENTS);
    const portMat = createWaterOverlayMaterial("#fb7185", 0.58, 0.13, 10, 0);
    const stbdMat = createWaterOverlayMaterial("#34d399", 0.58, 0.13, 10, 0);
    return {
      portGeom,
      stbdGeom,
      portMat,
      stbdMat,
      dispose() {
        portGeom.dispose();
        stbdGeom.dispose();
        portMat.dispose();
        stbdMat.dispose();
      },
    };
  });

  const cacheRef = useRef<LaylineScratch | null>(null);

  useFrame(() => {
    const cache = (cacheRef.current ??= createLaylineScratch());
    const state = useAppStore.getState();
    const frame = telemetryChannel.getLiveFrame();
    const windDirRad =
      state.mode === "simulation" || state.mode === "training"
        ? state.wind.trueWindDirRad
        : frame.trueWindDirRad;
    const windSpeedMps =
      state.mode === "simulation" || state.mode === "training"
        ? state.wind.trueWindSpeedMps
        : frame.trueWindSpeedMps;
    const vesselId = state.vesselProfileId;

    const dirty =
      cache.markId !== mark.id ||
      cache.markX !== mark.anchorX ||
      cache.markZ !== mark.anchorZ ||
      cache.vesselId !== vesselId ||
      Math.abs(cache.windDirRad - windDirRad) > 1e-3 ||
      Math.abs(cache.windSpeedMps - windSpeedMps) > 0.25;

    if (!dirty) return;
    cache.markId = mark.id;
    cache.markX = mark.anchorX;
    cache.markZ = mark.anchorZ;
    cache.windDirRad = windDirRad;
    cache.windSpeedMps = windSpeedMps;
    cache.vesselId = vesselId;

    const vessel = getVesselProfile(vesselId);
    const optimal = computeOptimalVmgAngles(vessel, Math.max(2, windSpeedMps));
    const isLeeward = mark.role === "leeward";
    cache.markPos.x = mark.anchorX;
    cache.markPos.z = mark.anchorZ;
    writeLaylineEndpointsInto(
      cache.markPos,
      windDirRad,
      isLeeward ? optimal.downwindTwaRad : optimal.upwindTwaRad,
      LAYLINE_LENGTH_M,
      cache.portTo,
      cache.stbdTo,
    );
    writeRibbonSegment(
      bundle.portGeom,
      LAYLINE_SEGMENTS,
      cache.markPos,
      cache.portTo,
      LAYLINE_HALF_WIDTH_M,
    );
    writeRibbonSegment(
      bundle.stbdGeom,
      LAYLINE_SEGMENTS,
      cache.markPos,
      cache.stbdTo,
      LAYLINE_HALF_WIDTH_M,
    );
  });

  return (
    <group name="LaylinesOverlayRoot">
      <mesh
        geometry={bundle.portGeom}
        material={bundle.portMat}
        frustumCulled={false}
        renderOrder={2}
      />
      <mesh
        geometry={bundle.stbdGeom}
        material={bundle.stbdMat}
        frustumCulled={false}
        renderOrder={2}
      />
    </group>
  );
}

function gatesOverlap(a: CourseGateSpec, b: CourseGateSpec): boolean {
  const sameOrder =
    Math.hypot(a.port.x - b.port.x, a.port.z - b.port.z) < 0.5 &&
    Math.hypot(a.starboard.x - b.starboard.x, a.starboard.z - b.starboard.z) < 0.5;
  const reversed =
    Math.hypot(a.port.x - b.starboard.x, a.port.z - b.starboard.z) < 0.5 &&
    Math.hypot(a.starboard.x - b.port.x, a.starboard.z - b.port.z) < 0.5;
  return sameOrder || reversed;
}

/**
 * Wave-draped 3D tactical course overlays: start/finish gate ribbons, animated mark target rings,
 * and port/starboard upwind/downwind Laylines.
 */
export function CourseOverlay3D() {
  const showCourse = useAppStore((state) => state.layers.courseOverlay);
  const showLaylines = useAppStore((state) => state.layers.laylines);
  const course = useAppStore((state) => state.activeCourse);

  if (!showCourse && !showLaylines) return null;

  const primaryMark = course.marks.find((m) => m.role === "windward") ?? course.marks[0] ?? null;
  const distinctFinishGate =
    course.finishGate && (!course.startGate || !gatesOverlap(course.startGate, course.finishGate))
      ? course.finishGate
      : null;

  return (
    <group name="CourseOverlay3DRoot">
      {showCourse && course.startGate && <GateRibbon gate={course.startGate} color="#38bdf8" />}
      {showCourse && distinctFinishGate && <GateRibbon gate={distinctFinishGate} color="#f59e0b" />}
      {showCourse && course.marks.length > 0 && <MarkTargetRings marks={course.marks} />}
      {showLaylines && primaryMark && <WaterLaylines mark={primaryMark} />}
    </group>
  );
}
