import type { HarborObstacleSpec } from "@/contracts";
import { shouldRenderHarborObstacles } from "@/domain";
import { useAppStore } from "@/store";
import { getWeatherAtmosphere } from "../../sky/atmosphere";
import { useDisposable } from "../../useDisposable";
import { resolveHarborLighthousePose } from "./geometries";
import { createHarborMaterials } from "./materials";
import {
  BreakwaterStructure,
  ChannelPostStructure,
  HarborLighthouse,
  PhotoTextures,
  PierDockStructure,
} from "./structures";

export { buildBreakwaterArmorGeometry, resolveHarborLighthousePose } from "./geometries";
export { HARBOR_PBR_TEXTURE_URLS } from "./materials";
export { computeLighthouseBeamStrength } from "./shaders";

function NearshoreHarborContent({
  obstacles,
}: {
  readonly obstacles: readonly HarborObstacleSpec[];
}) {
  const weather = useAppStore((state) => state.weatherPreset);
  const materials = useDisposable(createHarborMaterials);
  const nightBoost = getWeatherAtmosphere(weather).navLightStrength;
  const lighthousePose = resolveHarborLighthousePose(obstacles);

  return (
    <>
      <group name="NearshoreHarborRoot">
        {obstacles.map((obstacle) => {
          const shared = { obstacle, materials };
          switch (obstacle.kind) {
            case "breakwater":
              return <BreakwaterStructure key={obstacle.id} {...shared} obstacles={obstacles} />;
            case "channel-post":
              return <ChannelPostStructure key={obstacle.id} {...shared} nightBoost={nightBoost} />;
            default:
              return <PierDockStructure key={obstacle.id} {...shared} />;
          }
        })}
      </group>
      {lighthousePose && (
        <HarborLighthouse
          pose={lighthousePose}
          materials={materials}
          weather={weather}
          nightBoost={nightBoost}
        />
      )}
      <PhotoTextures slots={materials.photos} />
    </>
  );
}

/**
 * Renders the nearshore harbor (rock-armored breakwaters, timber-decked piers and lateral beacons)
 * 1:1 from `activeCourse.obstacles`, plus the lighthouse on the west breakwater, whenever
 * `shouldRenderHarborObstacles` allows it. Allocates GPU materials/textures only while active.
 */
export function NearshoreHarbor() {
  const mode = useAppStore((state) => state.mode);
  const course = useAppStore((state) => state.activeCourse);
  const activeDatasetMeta = useAppStore((state) => state.activeDatasetMeta);

  if (!shouldRenderHarborObstacles({ mode, course, activeDatasetMeta })) return null;
  return <NearshoreHarborContent obstacles={course.obstacles} />;
}
