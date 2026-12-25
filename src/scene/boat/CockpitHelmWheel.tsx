import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  BoxGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  SphereGeometry,
  TorusGeometry,
  type BufferGeometry,
  type Group,
  type Mesh,
} from "three";
import { telemetryChannel } from "@/store";
import { atmosphereUniforms } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";
import { createHardwareMaterial, finishPart, mergeParts } from "./hardware";
import { createCompassCardTexture, createPlotterTexture } from "./sailCanvasTextures";
import type { Point } from "./sailGeometry";

const WHEEL_GEAR_RATIO = 2.8;
const SPOKES = 6;
const CARBON = "#141a21";
const STEEL = "#d8e0e6";
/** The binnacle stands just ahead of the wheel hub. */
const BINNACLE_Z = -0.16;
const CARD_Y = 0.045;

function placed(geometry: BufferGeometry, [x, y, z]: Point): BufferGeometry {
  return geometry.translate(x, y, z);
}

/** Leather-wrapped rim, king-spoke marker, hub and spokes, turning about Z. */
function createWheelGeometry(radiusM: number): BufferGeometry {
  const parts = [
    finishPart(new TorusGeometry(radiusM, 0.019, 12, 56), "#1d232b", "leather"),
    finishPart(
      placed(new CylinderGeometry(0.0235, 0.0235, 0.06, 12).rotateZ(Math.PI / 2), [0, radiusM, 0]),
      "#dc2626",
      "leather",
    ),
    finishPart(new CylinderGeometry(0.05, 0.058, 0.1, 18).rotateX(Math.PI / 2), CARBON, "carbon"),
  ];
  for (let i = 0; i < SPOKES; i++) {
    parts.push(
      finishPart(
        placed(new CylinderGeometry(0.0085, 0.011, radiusM, 8), [0, radiusM / 2, 0]).rotateZ(
          (i * 2 * Math.PI) / SPOKES,
        ),
        STEEL,
        "steel",
      ),
    );
  }
  return mergeParts(parts);
}

/** Compass bowl and instrument pod, on top of the pedestal that belongs to the hull model. */
function createBinnacleGeometry(wheels: readonly Point[], withPedestal: boolean): BufferGeometry {
  const parts: BufferGeometry[] = [];
  for (const [x, y, z] of wheels) {
    const at = (geometry: BufferGeometry, dy: number, dz: number) =>
      placed(geometry, [x, y + dy, z + dz]);
    parts.push(
      finishPart(
        at(new CylinderGeometry(0.104, 0.12, 0.05, 24), 0.12, BINNACLE_Z),
        CARBON,
        "carbon",
      ),
      finishPart(
        at(new TorusGeometry(0.1, 0.008, 8, 28).rotateX(Math.PI / 2), 0.146, BINNACLE_Z),
        STEEL,
        "steel",
      ),
      finishPart(
        at(new BoxGeometry(0.27, 0.13, 0.034).rotateX(-0.42), 0.27, BINNACLE_Z - 0.115),
        CARBON,
        "carbon",
      ),
    );
    if (withPedestal) {
      parts.push(
        finishPart(
          at(new CylinderGeometry(0.088, 0.115, 0.78, 18), -0.28, BINNACLE_Z),
          CARBON,
          "carbon",
        ),
      );
    }
  }
  return mergeParts(parts);
}

function mergeAtWheels(
  wheels: readonly Point[],
  create: () => BufferGeometry,
  dy: number,
  dz: number,
): BufferGeometry {
  return mergeParts(wheels.map(([x, y, z]) => placed(create(), [x, y + dy, z + dz])));
}

function createHelmAssets(wheels: readonly Point[], radiusM: number, withPedestal: boolean) {
  const compassTexture = createCompassCardTexture();
  const plotterTexture = createPlotterTexture();
  const wheel = createWheelGeometry(radiusM);
  const binnacles = createBinnacleGeometry(wheels, withPedestal);
  const screens = mergeAtWheels(
    wheels,
    () => new PlaneGeometry(0.235, 0.1).translate(0, 0, 0.0185).rotateX(-0.42),
    0.27,
    BINNACLE_Z - 0.115,
  );
  const domes = mergeAtWheels(
    wheels,
    () => new SphereGeometry(0.094, 22, 12, 0, 2 * Math.PI, 0, Math.PI * 0.5),
    0.145,
    BINNACLE_Z,
  );
  const card = new CircleGeometry(0.084, 32).rotateX(-Math.PI / 2);
  const hardware = createHardwareMaterial();
  const cardMaterial = new MeshStandardMaterial({
    map: compassTexture,
    emissive: new Color("#ffae52"),
    emissiveMap: compassTexture,
    emissiveIntensity: 0.08,
    roughness: 0.4,
  });
  const domeMaterial = new MeshPhysicalMaterial({
    color: "#d8ecff",
    roughness: 0.04,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
  });
  const screenMaterial = new MeshStandardMaterial({
    color: "#0a0f14",
    emissive: new Color("#ffffff"),
    emissiveMap: plotterTexture,
    emissiveIntensity: 0.9,
    roughness: 0.12,
  });
  const all = [
    compassTexture,
    plotterTexture,
    wheel,
    binnacles,
    screens,
    domes,
    card,
    hardware,
    cardMaterial,
    domeMaterial,
    screenMaterial,
  ];
  return {
    wheel,
    binnacles,
    screens,
    domes,
    card,
    hardware,
    cardMaterial,
    domeMaterial,
    screenMaterial,
    syncNightGlow(night: number) {
      cardMaterial.emissiveIntensity = 0.08 + 0.75 * night;
      screenMaterial.emissiveIntensity = 0.9 - 0.25 * night;
    },
    dispose() {
      for (const item of all) item.dispose();
    },
  };
}

interface Props {
  readonly wheels: readonly Point[];
  readonly radiusM: number;
  /** The procedural hull has no pedestal of its own. */
  readonly withPedestal?: boolean;
}

/** Live helm wheels and steering compasses, one per station. */
export function CockpitHelmWheel({ wheels, radiusM, withPedestal = false }: Props) {
  const wheelRefs = useRef<(Mesh | null)[]>([]);
  const cardsRef = useRef<Group>(null);
  const assets = useDisposable(
    () => createHelmAssets(wheels, radiusM, withPedestal),
    [wheels, radiusM, withPedestal],
  );

  useFrame(() => {
    const frame = telemetryChannel.getLiveFrame();
    for (let i = 0; i < wheelRefs.current.length; i++) {
      const wheel = wheelRefs.current[i];
      if (wheel) wheel.rotation.z = -frame.rudderAngleRad * WHEEL_GEAR_RATIO;
    }
    const cards = cardsRef.current?.children;
    if (cards) {
      // The card holds magnetic north while the vessel turns clockwise beneath it.
      for (let i = 0; i < cards.length; i++) cards[i]!.rotation.y = frame.headingRad;
    }
    assets.syncNightGlow(atmosphereUniforms.uniforms.uNightMix.value);
  });

  return (
    <group name="CockpitHelmStation">
      <mesh geometry={assets.binnacles} material={assets.hardware} castShadow receiveShadow />
      <mesh geometry={assets.screens} material={assets.screenMaterial} />
      <group ref={cardsRef} name="CockpitBinnacleCompass">
        {wheels.map(([x, y, z]) => (
          <mesh
            key={x}
            position={[x, y + 0.12 + CARD_Y, z + BINNACLE_Z]}
            geometry={assets.card}
            material={assets.cardMaterial}
          />
        ))}
      </group>
      <mesh geometry={assets.domes} material={assets.domeMaterial} />
      {wheels.map((position, i) => (
        <mesh
          key={position[0]}
          ref={(mesh) => {
            wheelRefs.current[i] = mesh;
          }}
          name="CockpitHelmWheel"
          position={[...position]}
          geometry={assets.wheel}
          material={assets.hardware}
          castShadow
          receiveShadow
        />
      ))}
    </group>
  );
}
