import { Color, MeshStandardMaterial, SphereGeometry } from "three";
import { BOAT_RIG_DIMENSIONS } from "@/contracts";
import { useAppStore } from "@/store";
import { getWeatherAtmosphere } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";

function createNavLightAssets() {
  const bulbGeom = new SphereGeometry(0.085, 10, 8);
  const mastBulbGeom = new SphereGeometry(0.1, 10, 8);
  const portRed = new MeshStandardMaterial({
    color: new Color("#ff2a2a"),
    emissive: new Color("#ff2222"),
    emissiveIntensity: 3.2,
    roughness: 0.2,
  });
  const stbdGreen = new MeshStandardMaterial({
    color: new Color("#1eff6a"),
    emissive: new Color("#18f060"),
    emissiveIntensity: 3.2,
    roughness: 0.2,
  });
  const whiteLight = new MeshStandardMaterial({
    color: new Color("#fff8e6"),
    emissive: new Color("#fff3d4"),
    emissiveIntensity: 3.0,
    roughness: 0.2,
  });
  const cockpitGlow = new MeshStandardMaterial({
    color: new Color("#ffb866"),
    emissive: new Color("#ff9f43"),
    emissiveIntensity: 1.8,
    roughness: 0.35,
  });
  const all = [bulbGeom, mastBulbGeom, portRed, stbdGreen, whiteLight, cockpitGlow];
  return {
    bulbGeom,
    mastBulbGeom,
    portRed,
    stbdGreen,
    whiteLight,
    cockpitGlow,
    dispose() {
      for (const item of all) item.dispose();
    },
  };
}

function NavigationLightsContent({ strength }: { readonly strength: number }) {
  const assets = useDisposable(createNavLightAssets);
  const bowZ = BOAT_RIG_DIMENSIONS.bowZ + 0.55;
  const sternZ = BOAT_RIG_DIMENSIONS.sternZ - 0.2;
  const mastTopY = BOAT_RIG_DIMENSIONS.mastHeightM + 0.25;
  const mastZ = BOAT_RIG_DIMENSIONS.mastBaseZ;

  return (
    <group name="NavigationLightsRoot">
      {/* Port side light (red, 112.5° port bow sector) */}
      <mesh position={[-0.42, 1.32, bowZ]} geometry={assets.bulbGeom} material={assets.portRed} />
      <pointLight
        position={[-0.55, 1.38, bowZ]}
        color="#ff3333"
        intensity={2.6 * strength}
        distance={9}
        decay={2}
      />

      {/* Starboard side light (green, 112.5° starboard bow sector) */}
      <mesh position={[0.42, 1.32, bowZ]} geometry={assets.bulbGeom} material={assets.stbdGreen} />
      <pointLight
        position={[0.55, 1.38, bowZ]}
        color="#22ff77"
        intensity={2.6 * strength}
        distance={9}
        decay={2}
      />

      {/* Stern light (white, 135° aft sector) */}
      <mesh position={[0, 1.28, sternZ]} geometry={assets.bulbGeom} material={assets.whiteLight} />
      <pointLight
        position={[0, 1.38, sternZ + 0.15]}
        color="#fff4d6"
        intensity={2.2 * strength}
        distance={10}
        decay={2}
      />

      {/* Masthead all-round white anchor / steaming light */}
      <mesh
        position={[0, mastTopY, mastZ]}
        geometry={assets.mastBulbGeom}
        material={assets.whiteLight}
      />
      <pointLight
        position={[0, mastTopY + 0.15, mastZ]}
        color="#fff6e0"
        intensity={3.5 * strength}
        distance={18}
        decay={2}
      />

      {/* Warm amber cockpit binnacle & companionway glow */}
      <mesh position={[0, 1.22, 1.85]} geometry={assets.bulbGeom} material={assets.cockpitGlow} />
      <pointLight
        position={[0, 1.55, 2.35]}
        color="#ffae5c"
        intensity={3.0 * strength}
        distance={8.5}
        decay={2}
      />
    </group>
  );
}

/**
 * COLREGs marine navigation lights (Port Red 112.5°, Starboard Green 112.5°, Stern White,
 * Masthead all-round white, and warm cockpit illumination) lit automatically in dusk & squall.
 * Allocates GPU geometries and materials only while active.
 */
export function NavigationLights() {
  const weather = useAppStore((state) => state.weatherPreset);
  const spec = getWeatherAtmosphere(weather);

  if (!spec.navLightsActive) return null;

  return <NavigationLightsContent strength={spec.navLightStrength} />;
}
