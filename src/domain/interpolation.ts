import {
  TELEMETRY_FIELD_KEYS,
  copyTelemetryFrame,
  createNeutralTelemetryFrame,
  type MutableTelemetryFrame,
  type TelemetryDataset,
} from "@/contracts";
import { normalizeAngle2Pi, normalizeAnglePi, shortestAngleDelta } from "./coordinates";

const NEUTRAL_FRAME = createNeutralTelemetryFrame();

/**
 * Sample a time-ordered dataset directly into the caller's frame.
 * Returns `false` without indexing `frames[0]` or mutating `target` when `frames` is empty.
 */
export function trySampleDatasetAtTime(
  { frames }: TelemetryDataset,
  timeSec: number,
  target: MutableTelemetryFrame,
): boolean {
  if (frames.length === 0) return false;
  let lo = 0;
  let hi = frames.length - 1;
  if (timeSec <= frames[lo]!.timestampSec) {
    copyTelemetryFrame(target, frames[lo]!);
    return true;
  }
  if (timeSec >= frames[hi]!.timestampSec) {
    copyTelemetryFrame(target, frames[hi]!);
    return true;
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (frames[mid]!.timestampSec <= timeSec) lo = mid;
    else hi = mid;
  }
  const a = frames[lo]!;
  const b = frames[hi]!;
  if (timeSec <= a.timestampSec || b.timestampSec === a.timestampSec) {
    copyTelemetryFrame(target, a);
    return true;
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
  return true;
}

/**
 * Sample a time-ordered dataset directly into the caller's frame.
 * For empty datasets, safely writes a neutral frame into `target` without throwing.
 */
export function sampleDatasetAtTime(
  dataset: TelemetryDataset,
  timeSec: number,
  target: MutableTelemetryFrame,
): MutableTelemetryFrame {
  if (!trySampleDatasetAtTime(dataset, timeSec, target)) {
    copyTelemetryFrame(target, NEUTRAL_FRAME);
  }
  return target;
}
