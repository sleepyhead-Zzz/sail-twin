import { BackSide, ShaderMaterial } from "three";
import { useDisposable } from "../useDisposable";
import { SEA_COLOR, SKY_GLSL, glslColor } from "./atmosphere";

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
void main() {
  vec3 dir = normalize(vDirection);
  vec3 color = skyRadiance(dir);
  color += SUN_TINT * 6.0 * smoothstep(0.99985, 0.99995, dot(dir, SUN_DIR));
  // Only the image-based light sees this far below the horizon.
  color = mix(color, ${glslColor(SEA_COLOR)}, smoothstep(0.08, 0.35, -dir.y));
  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function createSkyMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    side: BackSide,
    depthWrite: false,
  });
}

export function SkyDome() {
  const material = useDisposable(createSkyMaterial);
  return (
    <mesh material={material} frustumCulled={false} renderOrder={-1}>
      <sphereGeometry args={[100, 32, 24]} />
    </mesh>
  );
}
