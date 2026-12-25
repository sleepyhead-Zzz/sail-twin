import {
  DEFAULT_PLAYBACK_STATE,
  type ComparisonTrackConfig,
  type TelemetryDataset,
} from "@/contracts";
import { COMPARISON_TRACK_COLORS, MAX_COMPARISON_VESSELS } from "../multiVesselChannel";
import type { AppSliceCreator, AppState, ReplayActions } from "./types";

function upsertDataset(
  registry: readonly TelemetryDataset[],
  dataset: TelemetryDataset,
): readonly TelemetryDataset[] {
  const index = registry.findIndex((entry) => entry.meta.id === dataset.meta.id);
  if (index === -1) return [...registry, dataset];
  const next = registry.slice();
  next[index] = dataset;
  return next;
}

function resolveBuiltinDataset(
  current: TelemetryDataset | null,
  incoming: TelemetryDataset,
): TelemetryDataset | null {
  if (incoming.meta.source !== "builtin") return current;
  if (current === null || current.meta.id === incoming.meta.id) return incoming;
  return current;
}

function pickNextComparisonColor(existing: readonly ComparisonTrackConfig[]): string {
  const used = new Set(existing.map((track) => track.color));
  for (const color of COMPARISON_TRACK_COLORS) {
    if (!used.has(color)) return color;
  }
  return COMPARISON_TRACK_COLORS[existing.length % COMPARISON_TRACK_COLORS.length]!;
}

export function buildActiveDatasetPatch(dataset: TelemetryDataset | null, loop = true) {
  return {
    activeDataset: dataset,
    activeDatasetMeta: dataset?.meta ?? null,
    activeDatasetId: dataset?.meta.id ?? null,
    playback: dataset
      ? { ...DEFAULT_PLAYBACK_STATE, loop, durationSec: dataset.meta.durationSec }
      : { ...DEFAULT_PLAYBACK_STATE, loop },
  };
}

export function resolveReplayDataset(state: AppState): TelemetryDataset | null {
  if (state.preferredReplayDatasetId !== null) {
    const preferred = state.datasetRegistry.find(
      (entry) => entry.meta.id === state.preferredReplayDatasetId,
    );
    if (preferred) return preferred;
    if (state.activeDataset?.meta.id === state.preferredReplayDatasetId) return state.activeDataset;
  }
  return state.recordedDataset ?? state.builtinDataset;
}

export const createReplaySlice: AppSliceCreator<ReplayActions> = (set, get) => ({
  setPlayback: (patch) => set(({ playback }) => ({ playback: { ...playback, ...patch } })),
  setPlaybackLoop: (loop) => set(({ playback }) => ({ playback: { ...playback, loop } })),
  seekPlayback: (timeSec) =>
    set(({ playback }) => ({
      playback: {
        ...playback,
        timeSec: Math.max(0, Math.min(playback.durationSec, timeSec)),
        seekGeneration: playback.seekGeneration + 1,
      },
    })),

  toggleComparisonTrack: (track) =>
    set(({ comparisonTracks }) => {
      const exists = comparisonTracks.some((entry) => entry.datasetId === track.datasetId);
      if (exists) {
        return {
          comparisonTracks: comparisonTracks.filter((entry) => entry.datasetId !== track.datasetId),
        };
      }
      if (comparisonTracks.length >= MAX_COMPARISON_VESSELS) return { comparisonTracks };
      const color = track.color ?? pickNextComparisonColor(comparisonTracks);
      return {
        comparisonTracks: [...comparisonTracks, { ...track, color }],
      };
    }),
  setComparisonTracks: (tracks) =>
    set({ comparisonTracks: tracks.slice(0, MAX_COMPARISON_VESSELS) }),
  setGhostDatasetId: (ghostDatasetId) => set({ ghostDatasetId }),

  registerDataset: (dataset) =>
    set((state) => ({
      datasetRegistry: upsertDataset(state.datasetRegistry, dataset),
      builtinDataset: resolveBuiltinDataset(state.builtinDataset, dataset),
      recordedDataset: dataset.meta.source === "recorded" ? dataset : state.recordedDataset,
    })),

  upsertPersistedDataset: (dataset) =>
    set((state) => {
      const nextRegistry = upsertDataset(state.datasetRegistry, dataset);
      const isCurrentActive = state.activeDatasetId === dataset.meta.id;
      return {
        datasetRegistry: nextRegistry,
        builtinDataset: resolveBuiltinDataset(state.builtinDataset, dataset),
        recordedDataset: dataset.meta.source === "recorded" ? dataset : state.recordedDataset,
        ...(isCurrentActive
          ? {
              activeDataset: dataset,
              activeDatasetMeta: dataset.meta,
            }
          : {}),
      };
    }),

  renameDataset: (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return false;
    const existing = get().datasetRegistry.find((entry) => entry.meta.id === id);
    if (!existing) return false;
    const { autoName: _removed, ...restMeta } = existing.meta;
    const renamed: TelemetryDataset = {
      ...existing,
      meta: { ...restMeta, name: trimmed },
    };
    set((current) => ({
      datasetRegistry: upsertDataset(current.datasetRegistry, renamed),
      activeDataset: current.activeDatasetId === id ? renamed : current.activeDataset,
      activeDatasetMeta: current.activeDatasetId === id ? renamed.meta : current.activeDatasetMeta,
      builtinDataset: current.builtinDataset?.meta.id === id ? renamed : current.builtinDataset,
      recordedDataset: current.recordedDataset?.meta.id === id ? renamed : current.recordedDataset,
      comparisonTracks: current.comparisonTracks.map((track) =>
        track.datasetId === id ? { ...track, label: trimmed } : track,
      ),
    }));
    return true;
  },

  selectDataset: (id) => {
    const state = get();
    const found = state.datasetRegistry.find((entry) => entry.meta.id === id);
    if (!found) return false;
    set({
      ...buildActiveDatasetPatch(found, state.playback.loop),
      preferredReplayDatasetId: found.meta.id,
    });
    return true;
  },

  removeDataset: (id) =>
    set((state) => {
      const nextRegistry = state.datasetRegistry.filter((entry) => entry.meta.id !== id);
      const nextBuiltin = state.builtinDataset?.meta.id === id ? null : state.builtinDataset;
      const nextRecorded = state.recordedDataset?.meta.id === id ? null : state.recordedDataset;
      const nextComparisons = state.comparisonTracks.filter((track) => track.datasetId !== id);
      const nextGhost = state.ghostDatasetId === id ? null : state.ghostDatasetId;
      const preferred =
        state.preferredReplayDatasetId === id ? null : state.preferredReplayDatasetId;
      if (state.activeDatasetId !== id) {
        return {
          datasetRegistry: nextRegistry,
          builtinDataset: nextBuiltin,
          recordedDataset: nextRecorded,
          comparisonTracks: nextComparisons,
          ghostDatasetId: nextGhost,
          preferredReplayDatasetId: preferred,
        };
      }
      const fallback = nextRecorded ?? nextBuiltin ?? nextRegistry[0] ?? null;
      return {
        datasetRegistry: nextRegistry,
        builtinDataset: nextBuiltin,
        recordedDataset: nextRecorded,
        comparisonTracks: nextComparisons,
        ghostDatasetId: nextGhost,
        preferredReplayDatasetId: fallback?.meta.id ?? null,
        ...buildActiveDatasetPatch(fallback, state.playback.loop),
      };
    }),

  setActiveDataset: (dataset) =>
    set((state) => {
      if (dataset === null) {
        return {
          ...buildActiveDatasetPatch(null, state.playback.loop),
          preferredReplayDatasetId: null,
        };
      }
      return {
        ...buildActiveDatasetPatch(dataset, state.playback.loop),
        datasetRegistry: upsertDataset(state.datasetRegistry, dataset),
        builtinDataset: resolveBuiltinDataset(state.builtinDataset, dataset),
        recordedDataset: dataset.meta.source === "recorded" ? dataset : state.recordedDataset,
        preferredReplayDatasetId: dataset.meta.id,
      };
    }),

  setRecordedDataset: (recordedDataset) =>
    set((state) => {
      if (recordedDataset === null) {
        const droppedId = state.recordedDataset?.meta.id ?? null;
        const nextRegistry =
          droppedId === null
            ? state.datasetRegistry
            : state.datasetRegistry.filter(
                (entry) => !(entry.meta.id === droppedId && entry.meta.source === "recorded"),
              );
        const droppedWasActive =
          droppedId !== null &&
          state.activeDatasetId === droppedId &&
          state.activeDataset?.meta.source === "recorded";
        if (droppedWasActive) {
          const fallback = state.builtinDataset ?? nextRegistry[0] ?? null;
          return {
            recordedDataset: null,
            datasetRegistry: nextRegistry,
            preferredReplayDatasetId: fallback?.meta.id ?? null,
            ...buildActiveDatasetPatch(fallback, state.playback.loop),
          };
        }
        return {
          recordedDataset: null,
          datasetRegistry: nextRegistry,
          preferredReplayDatasetId:
            state.preferredReplayDatasetId === droppedId ? null : state.preferredReplayDatasetId,
        };
      }
      return {
        recordedDataset,
        datasetRegistry: upsertDataset(state.datasetRegistry, recordedDataset),
        preferredReplayDatasetId: recordedDataset.meta.id,
      };
    }),

  setRecording: (isRecording) => set({ isRecording }),
});
