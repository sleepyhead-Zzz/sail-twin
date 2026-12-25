import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Color, MeshBasicMaterial, SphereGeometry, type BufferGeometry, type Group } from "three";
import { atmosphereUniforms } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";
import { finishPart, mergeParts } from "./hardware";
import type { Point } from "./sailGeometry";
import type { RigFittings } from "./vesselVisuals";

const PORT_RED = "#ff2a1f";
const STARBOARD_GREEN = "#12e07a";
const WARM_WHITE = "#ffe9c4";
/** Unlit lenses by day; above the bloom threshold, so lamps bloom at night. */
const DAY_LEVEL = 0.32;
const NIGHT_LEVEL = 2.6;

/** Full strength at night, and enough to be seen by through a squall. */
export function computeNavLightLevel(nightMix: number, overcast: number): number {
  return Math.min(1, Math.max(0, Math.max(nightMix * 1.08, overcast * 0.6 - 0.1)));
}

function createLampAssets(
  { sideLight: [x, y, z], sternLight, mastheadY }: RigFittings,
  mastZ: number,
) {
  const lamp = (radius: number, at: Point, color: string): BufferGeometry =>
    finishPart(new SphereGeometry(radius, 12, 8).translate(...at), color, "paint");
  const geometry = mergeParts([
    lamp(0.042, [-x, y, z], PORT_RED),
    lamp(0.042, [x, y, z], STARBOARD_GREEN),
    lamp(0.045, sternLight, WARM_WHITE),
    lamp(0.055, [0, mastheadY + 0.07, mastZ], WARM_WHITE),
  ]);
  const material = new MeshBasicMaterial({ vertexColors: true, color: new Color(1, 1, 1) });
  return {
    geometry,
    material,
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

interface Props {
  readonly fittings: RigFittings;
  readonly mastZ: number;
}

/**
 * COLREGs side, stern and masthead lights with a warm cockpit glow.
 * The lights stay mounted and only dim: adding or removing one would recompile every lit material.
 */
export function NavigationLights({ fittings, mastZ }: Props) {
  const lightsRef = useRef<Group>(null);
  const { geometry, material } = useDisposable(
    () => createLampAssets(fittings, mastZ),
    [fittings, mastZ],
  );
  const { sideLight, cockpitLight } = fittings;

  useFrame(() => {
    const { uNightMix, uOvercast } = atmosphereUniforms.uniforms;
    const level = computeNavLightLevel(uNightMix.value, uOvercast.value);
    material.color.setScalar(DAY_LEVEL + (NIGHT_LEVEL - DAY_LEVEL) * level);
    const lights = lightsRef.current;
    if (!lights) return;
    for (let i = 0; i < lights.children.length; i++) {
      const light = lights.children[i]!;
      if ("intensity" in light) light.intensity = level * Number(light.userData.peak);
    }
  });

  return (
    <group name="NavigationLightsRoot">
      <mesh geometry={geometry} material={material} />
      <group ref={lightsRef}>
        <pointLight
          position={[-sideLight[0] - 0.25, sideLight[1] + 0.1, sideLight[2] + 0.15]}
          color={PORT_RED}
          intensity={0}
          distance={5}
          decay={2}
          userData={{ peak: 0.9 }}
        />
        <pointLight
          position={[sideLight[0] + 0.25, sideLight[1] + 0.1, sideLight[2] + 0.15]}
          color={STARBOARD_GREEN}
          intensity={0}
          distance={5}
          decay={2}
          userData={{ peak: 0.9 }}
        />
        <pointLight
          position={[...cockpitLight]}
          color="#ffae5c"
          intensity={0}
          distance={7}
          decay={2}
          userData={{ peak: 2.4 }}
        />
      </group>
    </group>
  );
}
