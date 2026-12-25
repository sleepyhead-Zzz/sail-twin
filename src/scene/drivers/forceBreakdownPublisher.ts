import {
  DEFAULT_CONTROL_INPUTS,
  copyTelemetryFrame,
  createEmptyForceBreakdown,
  createNeutralTelemetryFrame,
  type CanonicalTelemetryFrame,
  type CurrentParams,
  type ReefLevel,
  type SeaStateParams,
  type VesselProfile,
  type VesselProfileId,
} from "@/contracts";
import { computeForceBreakdownInto, createWaveFieldSampler, getVesselProfile } from "@/domain";
import { forceChannel } from "@/store";

/**
 * Pre-allocated, zero-allocation force-vector publisher shared by `ReplayDriver` and `LiveDriver`
 * inside 60fps `useFrame` loops.
 */
export interface ForceBreakdownPublisher {
  sync(
    enabled: boolean,
    shouldUpdate: boolean,
    liveFrame: Readonly<CanonicalTelemetryFrame>,
    seaState: SeaStateParams,
    vesselProfileId: VesselProfileId,
    current: CurrentParams,
    reefLevel: ReefLevel,
  ): void;
  clear(): void;
}

export function createForceBreakdownPublisher(): ForceBreakdownPublisher {
  const waves = createWaveFieldSampler();
  const breakdown = createEmptyForceBreakdown();
  const hull = Object.assign(createNeutralTelemetryFrame(), {
    angularVelocityWorld: { x: 0, y: 0, z: 0 },
  });
  const wind = { trueWindSpeedMps: 0, trueWindDirRad: 0 };
  const sheets = { ...DEFAULT_CONTROL_INPUTS, autoTrim: false };
  const hydroOptions: {
    vessel: VesselProfile;
    current: CurrentParams;
    reefLevel: ReefLevel;
  } = {
    vessel: getVesselProfile("racer-11m"),
    current: { speedMps: 0, setDirRad: 0 },
    reefLevel: 0,
  };
  let wasEnabled = false;

  function clear(): void {
    if (!wasEnabled) return;
    wasEnabled = false;
    forceChannel.clear();
  }

  function sync(
    enabled: boolean,
    shouldUpdate: boolean,
    liveFrame: Readonly<CanonicalTelemetryFrame>,
    seaState: SeaStateParams,
    vesselProfileId: VesselProfileId,
    current: CurrentParams,
    reefLevel: ReefLevel,
  ): void {
    if (!enabled) {
      clear();
      return;
    }
    if (!shouldUpdate && wasEnabled) return;
    copyTelemetryFrame(hull, liveFrame);
    wind.trueWindSpeedMps = liveFrame.trueWindSpeedMps;
    wind.trueWindDirRad = liveFrame.trueWindDirRad;
    sheets.mainSailAngleRad = liveFrame.mainSailAngleRad;
    sheets.jibSailAngleRad = liveFrame.jibSailAngleRad;
    sheets.rudderAngleRad = liveFrame.rudderAngleRad;
    hydroOptions.vessel = getVesselProfile(vesselProfileId);
    hydroOptions.current = current;
    hydroOptions.reefLevel = reefLevel;
    computeForceBreakdownInto(breakdown, hull, wind, seaState, sheets, waves, hydroOptions);
    forceChannel.publishSnapshot(breakdown);
    wasEnabled = true;
  }

  return { sync, clear };
}
