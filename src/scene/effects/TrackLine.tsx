import { useFrame } from "@react-three/fiber";
import { Color, DoubleSide, ShaderMaterial } from "three";
import type { CanonicalTelemetryFrame, TelemetryDataset } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { WAVE_GLSL, oceanWaves } from "../ocean/waveUniforms";
import { atmosphereUniforms } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";
import { TrackRibbon } from "./trackRibbon";

/** Longer than one clamped 4x replay step, so only seeks break the trail. */
const TRAIL_GAP_SEC = 0.6;

const VERTEX = /* glsl */ `
attribute float aOrder;
uniform float uLift;
varying float vOrder;
varying float vDistance;
${WAVE_GLSL}
void main() {
  vOrder = aOrder;
  // Drape over the live sea so passing crests never swallow the line.
  float y = waveElevation(position.xz - uWaveCenter) + uLift;
  vec4 eye = viewMatrix * vec4(position.x, y, position.z, 1.0);
  vDistance = length(eye.xyz);
  gl_Position = projectionMatrix * eye;
}
`;

const FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uTailOpacity;
uniform float uPointCount;
uniform float uFogDensity;
varying float vOrder;
varying float vDistance;
void main() {
  float age = clamp(vOrder / max(uPointCount - 1.0, 1.0), 0.0, 1.0);
  float haze = exp(-pow(uFogDensity * vDistance, 2.0));
  gl_FragColor = vec4(uColor, mix(uTailOpacity, uOpacity, age) * haze);
  #include <colorspace_fragment>
}
`;

function createRibbonMaterial(color: string, opacity: number, tailOpacity: number, lift: number) {
  return new ShaderMaterial({
    uniforms: {
      ...oceanWaves.uniforms,
      uFogDensity: atmosphereUniforms.uniforms.uFogDensity,
      uColor: { value: new Color(color) },
      uOpacity: { value: opacity },
      uTailOpacity: { value: tailOpacity },
      uPointCount: { value: 0 },
      uLift: { value: lift },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    side: DoubleSide,
    transparent: true,
    depthWrite: false,
  });
}

const createReferenceMaterial = () => createRibbonMaterial("#7f93ab", 0.5, 0.5, 0.1);

/**
 * The sailed trail: appends new telemetry vertices incrementally in-place and falls back to a
 * full rebuild only on initial sync, reset/clear, multi-frame jump, or ring-buffer wrap.
 */
export class SailedTrailBuffer {
  readonly ribbon: TrackRibbon;
  readonly material = createRibbonMaterial("#38d6f8", 0.72, 0.12, 0.14);
  private lastTimeSec = 0;
  private lastVersion = -1;
  private lastSize = 0;

  constructor(private readonly channel = telemetryChannel) {
    this.ribbon = new TrackRibbon(channel.capacity, 0.085, 0.05);
  }

  refresh(): void {
    const version = this.channel.version;
    if (this.lastVersion === version) return;
    const size = this.channel.size;

    if (size === 0) {
      this.lastVersion = version;
      this.lastSize = 0;
      this.ribbon.clear();
      this.ribbon.commit();
      this.material.uniforms.uPointCount!.value = 0;
      return;
    }

    const canAppend =
      this.lastVersion !== -1 &&
      version === this.lastVersion + 1 &&
      size === this.lastSize + 1 &&
      this.ribbon.pointCount < this.channel.capacity;

    this.lastVersion = version;
    this.lastSize = size;

    if (canAppend) {
      const latest = this.channel.getLiveFrame();
      const step = latest.timestampSec - this.lastTimeSec;
      const gapBreak = step < 0 || step > TRAIL_GAP_SEC;
      this.lastTimeSec = latest.timestampSec;
      if (gapBreak) this.ribbon.clear();
      const prevCount = this.ribbon.pointCount;
      this.ribbon.push(latest.x, latest.z);
      if (gapBreak || this.ribbon.pointCount !== prevCount) {
        this.ribbon.commit();
        this.material.uniforms.uPointCount!.value = this.ribbon.pointCount;
      }
      return;
    }

    this.ribbon.clear();
    this.channel.forEachHistory(this.visit);
    this.ribbon.commit();
    this.material.uniforms.uPointCount!.value = this.ribbon.pointCount;
  }

  dispose(): void {
    this.ribbon.dispose();
    this.material.dispose();
  }

  private readonly visit = (frame: CanonicalTelemetryFrame): void => {
    const step = frame.timestampSec - this.lastTimeSec;
    this.lastTimeSec = frame.timestampSec;
    if (step < 0 || step > TRAIL_GAP_SEC) this.ribbon.clear();
    this.ribbon.push(frame.x, frame.z);
  };
}

const createTrail = () => new SailedTrailBuffer();

function ReferenceRoute({ dataset }: { dataset: TelemetryDataset }) {
  const material = useDisposable(createReferenceMaterial);
  const ribbon = useDisposable(() => {
    const route = new TrackRibbon(dataset.frames.length, 0.08, 0.25);
    for (const { x, z } of dataset.frames) route.push(x, z);
    route.commit();
    return route;
  }, [dataset]);
  return (
    <mesh geometry={ribbon.geometry} material={material} frustumCulled={false} renderOrder={1} />
  );
}

function SailedTrail() {
  const trail = useDisposable(createTrail);
  useFrame(() => trail.refresh());
  return (
    <mesh
      geometry={trail.ribbon.geometry}
      material={trail.material}
      frustumCulled={false}
      renderOrder={2}
    />
  );
}

export function TrackLine() {
  const visible = useAppStore((state) => state.layers.track);
  const dataset = useAppStore((state) => state.activeDataset);
  if (!visible) return null;
  return (
    <>
      {dataset && <ReferenceRoute dataset={dataset} />}
      <SailedTrail />
    </>
  );
}
