import { useAppStore, useThrottledTelemetry } from "@/store";

export function HudRoot() {
  const mode = useAppStore((state) => state.mode);
  const frame = useThrottledTelemetry();
  return (
    <aside className="pointer-events-none fixed top-4 left-4 font-mono text-sm">
      {mode} · {frame.timestampSec.toFixed(2)} s
    </aside>
  );
}
