import { DEFAULT_LIVE_STREAM_STATS } from "@/contracts";
import { forceChannel } from "../forceChannel";
import { liveBuffer } from "../liveBuffer";
import type { AppSliceCreator, LiveActions } from "./types";

export const createLiveSlice: AppSliceCreator<LiveActions> = (set) => ({
  setLiveStatus: (liveStatus) => set({ liveStatus }),
  setLiveConfig: (patch) => set(({ liveConfig }) => ({ liveConfig: { ...liveConfig, ...patch } })),
  setLiveStats: (patch) => set(({ liveStats }) => ({ liveStats: { ...liveStats, ...patch } })),
  resetLiveSession: () => {
    liveBuffer.clear();
    forceChannel.clear();
    set({
      liveStatus: "disconnected",
      liveStats: DEFAULT_LIVE_STREAM_STATS,
      maneuverAssist: null,
    });
  },
});
