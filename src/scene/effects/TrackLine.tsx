import { useEffect, useMemo } from "react";
import { useFrame } from "@react-three/fiber";
import { Color, DoubleSide, ShaderMaterial } from "three";
import type { CanonicalTelemetryFrame, TelemetryDataset } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { WAVE_GLSL, oceanWaves } from "../ocean/waveUniforms";
import { FOG_DENSITY } from "../sky/atmosphere";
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
varying float vOrder;
varying float vDistance;
void main() {
  float age = clamp(vOrder / max(uPointCount - 1.0, 1.0), 0.0, 1.0);
  float haze = exp(-pow(${FOG_DENSITY.toFixed(6)} * vDistance, 2.0));
  gl_FragColor = vec4(uColor, mix(uTailOpacity, uOpacity, age) * haze);
  #include <colorspace_fragment>
}
`;

function createRibbonMaterial(color: string, opacity: number, tailOpacity: number, lift: number) {
  return new ShaderMaterial({
    uniforms: {
      ...oceanWaves.uniforms,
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

const createReferenceMaterial = () => createRibbonMaterial("#7f93ab", 0.5, 0.5, 0.08);

/** The sailed trail: a ribbon refilled in place from the telemetry history. */
class Trail {
  readonly ribbon = new TrackRibbon(telemetryChannel.capacity, 0.13, 0.05);
  readonly material = createRibbonMaterial("#38d6f8", 0.95, 0.25, 0.12);
  private lastTimeSec = 0;
  private lastVersion = -1;

  refresh(): void {
    if (this.lastVersion === telemetryChannel.version) return;
    this.lastVersion = telemetryChannel.version;
    this.ribbon.clear();
    telemetryChannel.forEachHistory(this.visit);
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

const createTrail = () => new Trail();

function ReferenceRoute({ dataset }: { dataset: TelemetryDataset }) {
  const material = useDisposable(createReferenceMaterial);
  const ribbon = useMemo(() => {
    const route = new TrackRibbon(dataset.frames.length, 0.08, 0.25);
    for (const { x, z } of dataset.frames) route.push(x, z);
    route.commit();
    return route;
  }, [dataset]);
  useEffect(() => () => ribbon.dispose(), [ribbon]);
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
