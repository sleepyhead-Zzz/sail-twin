/**
 * Single source of truth for all static 3D environment maps, `.glb` models, and PBR/shader
 * textures served from `public/`.
 */

export const ENV_ASSETS = {
  oceanGoldenHdr: "/env/ocean_golden.hdr",
} as const;

export const MODEL_ASSETS = {
  sailboatGlb: "/models/sailboat.glb",
  buoyGlb: "/models/buoy.glb",
  raceMarkGlb: "/models/race-mark.glb",
  committeeBoatGlb: "/models/committee-boat.glb",
} as const;

export const TEXTURE_ASSETS = {
  waterNormal: "/textures/water_normal.webp",
  foamNoise: "/textures/foam_noise.webp",
  sailWeave: "/textures/sail_weave.webp",
  sailCarbon: "/textures/sail_carbon.webp",
  skyCloudsMidday: "/textures/sky_clouds_midday.webp",
  skyCloudsGolden: "/textures/sky_clouds_golden.webp",
  skyCloudsSquall: "/textures/sky_clouds_squall.webp",
  skyCloudsDusk: "/textures/sky_clouds_dusk.webp",
  harborStoneAlbedo: "/textures/harbor_stone_albedo.webp",
  harborStoneNormal: "/textures/harbor_stone_normal.webp",
  harborStoneRoughness: "/textures/harbor_stone_roughness.webp",
  harborTimberAlbedo: "/textures/harbor_timber_albedo.webp",
  harborTimberNormal: "/textures/harbor_timber_normal.webp",
  harborTimberRoughness: "/textures/harbor_timber_roughness.webp",
  harborConcreteAlbedo: "/textures/harbor_concrete_albedo.webp",
  harborConcreteNormal: "/textures/harbor_concrete_normal.webp",
  lighthouseTowerAlbedo: "/textures/lighthouse_tower_albedo.webp",
  lighthouseTowerNormal: "/textures/lighthouse_tower_normal.webp",
} as const;
