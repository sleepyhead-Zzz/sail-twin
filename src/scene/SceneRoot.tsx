import { useAppStore } from "@/store";

export function SceneRoot() {
  const mode = useAppStore((state) => state.mode);
  const cameraPreset = useAppStore((state) => state.cameraPreset);
  return (
    <main className="grid min-h-dvh place-items-center">
      <p>
        vela-sim · {mode} · {cameraPreset}
      </p>
    </main>
  );
}
