import {
  createNeutralTelemetryFrame,
  type ComparisonAlignment,
  type ComparisonTrackConfig,
  type MutableTelemetryFrame,
  type TelemetryDataset,
} from "@/contracts";
import { trySampleDatasetAtTime } from "@/domain";
import { COMPARISON_TRACK_COLORS, MAX_COMPARISON_VESSELS, type MultiVesselChannel } from "@/store";

interface SlotMetaCache {
  datasetId: string;
  label: string;
  color: string;
  isGhost: boolean;
}

export interface MultiVesselStepperState {
  readonly scratchFrame: MutableTelemetryFrame;
  readonly metaCache: SlotMetaCache[];
}

export function createMultiVesselStepperState(): MultiVesselStepperState {
  return {
    scratchFrame: createNeutralTelemetryFrame(),
    metaCache: Array.from({ length: MAX_COMPARISON_VESSELS }, () => ({
      datasetId: "",
      label: "",
      color: "",
      isGhost: false,
    })),
  };
}

function findDatasetById(
  registry: readonly TelemetryDataset[],
  id: string,
): TelemetryDataset | null {
  for (let i = 0; i < registry.length; i++) {
    const ds = registry[i]!;
    if (ds.meta.id === id) return ds;
  }
  return null;
}

function resolveSampleTimeSec(
  compDataset: TelemetryDataset,
  primaryTimeSec: number,
  primaryStartSec: number,
  alignment: ComparisonAlignment,
): number {
  if (alignment === "start") {
    const elapsed = Math.max(0, primaryTimeSec - primaryStartSec);
    const compStart = compDataset.frames[0]?.timestampSec ?? 0;
    return compStart + elapsed;
  }
  return primaryTimeSec;
}

function syncSlotMetaIfNeeded(
  channel: MultiVesselChannel,
  cache: SlotMetaCache,
  slotIndex: number,
  datasetId: string,
  label: string,
  color: string,
  isGhost: boolean,
): void {
  if (
    cache.datasetId === datasetId &&
    cache.label === label &&
    cache.color === color &&
    cache.isGhost === isGhost
  ) {
    return;
  }
  cache.datasetId = datasetId;
  cache.label = label;
  cache.color = color;
  cache.isGhost = isGhost;
  channel.setSlotMeta(slotIndex, {
    id: `slot-${slotIndex}-${datasetId}`,
    datasetId,
    label,
    color,
    isGhost,
    active: true,
  });
}

function clearTrailingSlots(
  channel: MultiVesselChannel,
  metaCache: SlotMetaCache[],
  fromIndex: number,
): void {
  for (let i = fromIndex; i < MAX_COMPARISON_VESSELS; i++) {
    const existing = channel.getSlot(i);
    if (existing && (existing.active || existing.datasetId !== "")) {
      channel.clearSlot(i);
    }
    const cache = metaCache[i]!;
    cache.datasetId = "";
    cache.label = "";
    cache.color = "";
    cache.isGhost = false;
  }
}

export function clearMultiVesselStepper(
  stepper: MultiVesselStepperState,
  channel: MultiVesselChannel,
): void {
  clearTrailingSlots(channel, stepper.metaCache, 0);
}

/**
 * Steps active comparison & ghost tracks into `multiVesselChannel` in place (zero allocations).
 * Supports both `"timestamp"` and `"start"` alignment modes up to `MAX_COMPARISON_VESSELS` (6).
 */
export function stepMultiVesselTracks(
  stepper: MultiVesselStepperState,
  channel: MultiVesselChannel,
  registry: readonly TelemetryDataset[],
  comparisonTracks: readonly ComparisonTrackConfig[],
  ghostDatasetId: string | null,
  primaryDatasetId: string | null,
  primaryTimeSec: number,
  primaryStartSec: number,
  defaultAlignment: ComparisonAlignment,
): number {
  let slotIndex = 0;
  let ghostIncluded = false;
  const scratch = stepper.scratchFrame;

  for (let i = 0; i < comparisonTracks.length && slotIndex < MAX_COMPARISON_VESSELS; i++) {
    const track = comparisonTracks[i]!;
    if (track.datasetId === primaryDatasetId) continue;
    const dataset = findDatasetById(registry, track.datasetId);
    if (!dataset || dataset.frames.length === 0) continue;

    const isGhost = track.isGhost || track.datasetId === ghostDatasetId;
    if (track.datasetId === ghostDatasetId) ghostIncluded = true;

    const sampleTimeSec = resolveSampleTimeSec(
      dataset,
      primaryTimeSec,
      primaryStartSec,
      track.alignment,
    );
    if (!trySampleDatasetAtTime(dataset, sampleTimeSec, scratch)) continue;

    syncSlotMetaIfNeeded(
      channel,
      stepper.metaCache[slotIndex]!,
      slotIndex,
      track.datasetId,
      track.label,
      track.color,
      isGhost,
    );
    channel.updateSlotPose(slotIndex, scratch);
    slotIndex++;
  }

  // Also step standalone coach ghost dataset if not already present in comparisonTracks.
  if (
    ghostDatasetId !== null &&
    !ghostIncluded &&
    ghostDatasetId !== primaryDatasetId &&
    slotIndex < MAX_COMPARISON_VESSELS
  ) {
    const ghostDataset = findDatasetById(registry, ghostDatasetId);
    if (ghostDataset && ghostDataset.frames.length > 0) {
      const sampleTimeSec = resolveSampleTimeSec(
        ghostDataset,
        primaryTimeSec,
        primaryStartSec,
        defaultAlignment,
      );
      if (trySampleDatasetAtTime(ghostDataset, sampleTimeSec, scratch)) {
        syncSlotMetaIfNeeded(
          channel,
          stepper.metaCache[slotIndex]!,
          slotIndex,
          ghostDatasetId,
          ghostDataset.meta.name,
          COMPARISON_TRACK_COLORS[0]!,
          true,
        );
        channel.updateSlotPose(slotIndex, scratch);
        slotIndex++;
      }
    }
  }

  clearTrailingSlots(channel, stepper.metaCache, slotIndex);
  return slotIndex;
}
