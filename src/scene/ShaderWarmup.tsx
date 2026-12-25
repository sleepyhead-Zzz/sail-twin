import { useEffect } from "react";
import { useThree } from "@react-three/fiber";
import { HalfFloatType, WebGLRenderTarget } from "three";
import { useAppStore } from "@/store";

/**
 * Compiles every material in the scene once it has loaded, including the parts that are still hidden,
 * so the first night or squall does not stall while its beams and lamps are built.
 */
export function ShaderWarmup() {
  const sceneReady = useAppStore((state) => state.sceneReady);
  const get = useThree((state) => state.get);

  useEffect(() => {
    if (!sceneReady) return;
    const timer = setTimeout(() => {
      const { gl, scene, camera } = get();
      // Programs depend on the output format, so compile against what the composer renders into.
      const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType });
      const previous = gl.getRenderTarget();
      gl.setRenderTarget(target);
      gl.compile(scene, camera);
      gl.setRenderTarget(previous);
      target.dispose();
    }, 0);
    return () => clearTimeout(timer);
  }, [sceneReady, get]);

  return null;
}
