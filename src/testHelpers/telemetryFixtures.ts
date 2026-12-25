import {
  DEG_TO_RAD,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type CanonicalTelemetryFrame,
  type DatasetAutoName,
  type DatasetSourceKind,
  type FieldProvenance,
  type MissionScorecard,
  type SeaStateParams,
  type TelemetryDataset,
  type TelemetryDatasetMeta,
  type TelemetryFieldKey,
} from "@/contracts";

type ProvenanceKind = FieldProvenance[TelemetryFieldKey];

export interface TestDatasetOptions {
  readonly id?: string;
  readonly name?: string;
  readonly source?: DatasetSourceKind;
  readonly durationSec?: number;
  readonly originGeo?: TelemetryDatasetMeta["originGeo"];
  readonly seaState?: SeaStateParams;
  readonly courseId?: string;
  readonly autoName?: DatasetAutoName;
  readonly frames?: readonly CanonicalTelemetryFrame[];
  readonly provenance?: ProvenanceKind;
  readonly provenanceOverrides?: Partial<Record<TelemetryFieldKey, ProvenanceKind>>;
  readonly fieldProvenance?: FieldProvenance;
  readonly meta?: Partial<TelemetryDatasetMeta>;
}

/** Builds a valid `TelemetryDataset` fixture using only `@/contracts` primitives. */
export function makeTestDataset(options: TestDatasetOptions = {}): TelemetryDataset {
  const defaultDuration = options.durationSec ?? 10;
  const frames: readonly CanonicalTelemetryFrame[] = options.frames ?? [
    createNeutralTelemetryFrame({ timestampSec: 0 }),
    createNeutralTelemetryFrame({ timestampSec: defaultDuration }),
  ];
  const durationSec =
    options.durationSec ??
    (frames.length >= 2
      ? Math.max(0, frames[frames.length - 1]!.timestampSec - frames[0]!.timestampSec)
      : 0);
  const fieldProvenance: FieldProvenance =
    options.fieldProvenance ??
    (options.provenanceOverrides
      ? {
          ...createDefaultFieldProvenance(options.provenance ?? "measured"),
          ...options.provenanceOverrides,
        }
      : createDefaultFieldProvenance(options.provenance ?? "measured"));

  const meta: TelemetryDatasetMeta = {
    id: options.id ?? "test-dataset",
    name: options.name ?? options.id ?? "Test Dataset",
    source: options.source ?? "recorded",
    durationSec,
    frameCount: frames.length,
    originGeo: options.originGeo !== undefined ? options.originGeo : null,
    ...(options.seaState !== undefined ? { seaState: options.seaState } : {}),
    ...(options.courseId !== undefined ? { courseId: options.courseId } : {}),
    ...(options.autoName !== undefined ? { autoName: options.autoName } : {}),
    ...options.meta,
  };

  return { meta, fieldProvenance, frames };
}

export interface TestSailingDatasetOptions {
  readonly id?: string;
  readonly name?: string;
  readonly derivedSog?: boolean;
  readonly durationSec?: number;
}

/** Builds the standard 2-frame sailing track fixture shared across DOM/HUD tests. */
export function makeTestSailingDataset(options: TestSailingDatasetOptions = {}): TelemetryDataset {
  const durationSec = options.durationSec ?? 60;
  return makeTestDataset({
    id: options.id ?? "test-track-dom",
    name: options.name ?? "DOM Test Track",
    source: "builtin",
    durationSec,
    ...(options.derivedSog
      ? { provenanceOverrides: { sogMps: "derived", vx: "derived", vz: "derived" } }
      : {}),
    frames: [
      createNeutralTelemetryFrame({
        timestampSec: 0,
        sogMps: 5.0,
        headingRad: 45 * DEG_TO_RAD,
        trueWindSpeedMps: 8.0,
        trueWindDirRad: 90 * DEG_TO_RAD,
      }),
      createNeutralTelemetryFrame({
        timestampSec: durationSec,
        sogMps: 5.5,
        headingRad: 45 * DEG_TO_RAD,
        trueWindSpeedMps: 8.0,
        trueWindDirRad: 90 * DEG_TO_RAD,
      }),
    ],
  });
}

/** Builds a valid `MissionScorecard` fixture with sensible defaults and clean field overrides. */
export function makeTestScorecard(overrides: Partial<MissionScorecard> = {}): MissionScorecard {
  const totalScore = overrides.totalScore ?? 88.5;
  return {
    id: "sc-test-1",
    missionId: "tack-drill",
    vesselProfileId: "racer-11m",
    courseId: "windward-leeward",
    completedAtMs: 1000,
    durationSec: 45,
    distanceM: 180,
    completionStatus: "completed",
    totalScore,
    grade: "A",
    baseScore: overrides.baseScore ?? totalScore,
    totalPenaltyPoints: 0,
    meanPolarEfficiencyPct: 90,
    validPolarRatio: 0.95,
    maxAbsRollRad: 0.35,
    dimensions: [],
    penalties: [],
    objectives: [],
    ...overrides,
  };
}
