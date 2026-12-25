import { useFrame } from "@react-three/fiber";
import { BackSide, ShaderMaterial } from "three";
import type { WeatherPresetId } from "@/contracts";
import { useAppStore } from "@/store";
import { useDisposable } from "../useDisposable";
import { SKY_GLSL, atmosphereUniforms, createAtmosphereUniforms } from "./atmosphere";

const VERTEX = /* glsl */ `
varying vec3 vDirection;
void main() {
  vDirection = position;
  // Ignore camera translation and sit just inside the far plane.
  vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = vec4(clip.xy, clip.w * 0.999999, clip.w);
}
`;

const FRAGMENT = /* glsl */ `
varying vec3 vDirection;
${SKY_GLSL}

float starHash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 dir = normalize(vDirection);
  vec3 color = skyRadiance(dir);
  color += SUN_TINT * uSunDiscIntensity * smoothstep(0.99975, 0.99995, dot(dir, SUN_DIR));

  // Crisp subtle starfield above the horizon in dusk/night mode.
  if (uNightMix > 0.45 && dir.y > 0.06) {
    vec3 cell = floor(dir * 260.0);
    float s = starHash(cell);
    float star = smoothstep(0.9965, 0.9995, s) * smoothstep(0.06, 0.28, dir.y);
    color += vec3(0.75, 0.86, 1.0) * star * (uNightMix - 0.45) * 1.4 * (1.0 - uOvercast);
  }

  // Only the image-based light sees this far below the horizon.
  color = mix(color, uSeaColor, smoothstep(0.08, 0.35, -dir.y));
  gl_FragColor = vec4(color, 1.0);
}
`;

function createSkyMaterial(staticPreset?: WeatherPresetId): ShaderMaterial {
  const uniforms = staticPreset
    ? createAtmosphereUniforms(staticPreset).uniforms
    : atmosphereUniforms.uniforms;
  return new ShaderMaterial({
    uniforms: { ...uniforms },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    side: BackSide,
    depthWrite: false,
  });
}

function AtmosphereDriver() {
  // Priority -1 updates shared atmosphere uniforms right before ocean, sails, rain, and lights render.
  useFrame((_, delta) => {
    atmosphereUniforms.update(useAppStore.getState().weatherPreset, delta);
  }, -1);
  return null;
}

export function SkyDome({ staticPreset }: { readonly staticPreset?: WeatherPresetId } = {}) {
  const material = useDisposable(() => createSkyMaterial(staticPreset), [staticPreset]);

  return (
    <>
      {staticPreset === undefined && <AtmosphereDriver />}
      <mesh material={material} frustumCulled={false} renderOrder={-1}>
        <sphereGeometry args={[100, 32, 24]} />
      </mesh>
    </>
  );
}
