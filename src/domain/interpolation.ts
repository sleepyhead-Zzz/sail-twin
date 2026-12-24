import {
  TELEMETRY_FIELD_KEYS,
  copyTelemetryFrame,
  type MutableTelemetryFrame,
  type TelemetryDataset,
} from "@/contracts";
import { normalizeAngle2Pi, normalizeAnglePi, shortestAngleDelta } from "./coordinates";

/** Sample a nonempty, time-ordered dataset directly into the caller's frame. */
export function sampleDatasetAtTime(
  { frames }: TelemetryDataset,
  timeSec: number,
  target: MutableTelemetryFrame,
): MutableTelemetryFrame {
  let lo = 0;
  let hi = frames.length - 1;
  if (timeSec <= frames[lo]!.timestampSec) {
    copyTelemetryFrame(target, frames[lo]!);
    return target;
  }
  if (timeSec >= frames[hi]!.timestampSec) {
    copyTelemetryFrame(target, frames[hi]!);
    return target;
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (frames[mid]!.timestampSec <= timeSec) lo = mid;
    else hi = mid;
  }
  const a = frames[lo]!;
  const b = frames[hi]!;
  if (timeSec === a.timestampSec) {
    copyTelemetryFrame(target, a);
    return target;
  }
  const fraction = (timeSec - a.timestampSec) / (b.timestampSec - a.timestampSec);
  for (let i = 0; i < TELEMETRY_FIELD_KEYS.length; i++) {
    const key = TELEMETRY_FIELD_KEYS[i]!;
    switch (key) {
      case "timestampSec":
        target.timestampSec = timeSec;
        break;
      case "headingRad":
      case "cogRad":
      case "trueWindDirRad":
        target[key] = normalizeAngle2Pi(a[key] + shortestAngleDelta(a[key], b[key]) * fraction);
        break;
      case "apparentWindAngleRad":
        target[key] = normalizeAnglePi(a[key] + shortestAngleDelta(a[key], b[key]) * fraction);
        break;
      default:
        target[key] = a[key] + (b[key] - a[key]) * fraction;
    }
  }
  return target;
}
