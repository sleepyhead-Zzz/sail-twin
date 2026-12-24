import { useEffect, useRef, useState } from "react";
import type { CanonicalTelemetryFrame } from "@/contracts";
import { telemetryChannel } from "./telemetryChannel";

export function useThrottledTelemetry(
  channel = telemetryChannel,
  hz = 12,
): Readonly<CanonicalTelemetryFrame> {
  const last = useRef({ channel, version: channel.version });
  const [frame, setFrame] = useState(() => ({ ...channel.getLiveFrame() }));

  useEffect(() => {
    function syncFrame() {
      if (last.current.channel === channel && last.current.version === channel.version) return;
      last.current.channel = channel;
      last.current.version = channel.version;
      setFrame({ ...channel.getLiveFrame() });
    }
    syncFrame();
    const timer = setInterval(syncFrame, 1000 / hz);
    return () => clearInterval(timer);
  }, [channel, hz]);

  return frame;
}
