import type { VesselProfileId } from "@/contracts";

export interface VesselLivery {
  readonly proceduralHull: string;
  readonly proceduralBootstripe: string;
  readonly proceduralBottom: string;
}

/** Hull, bootstripe and antifouling of the procedural stand-in. The models carry their own colours. */
export const VESSEL_LIVERIES: Readonly<Record<VesselProfileId, VesselLivery>> = {
  "trainer-7m": {
    proceduralHull: "#e8f3fa",
    proceduralBootstripe: "#0284c7",
    proceduralBottom: "#173247",
  },
  "racer-11m": {
    proceduralHull: "#f3f5f4",
    proceduralBootstripe: "#b3262e",
    proceduralBottom: "#1d3a4d",
  },
  "cruiser-13m": {
    proceduralHull: "#223b56",
    proceduralBootstripe: "#d4a84b",
    proceduralBottom: "#132333",
  },
};

export function getVesselLivery(id: VesselProfileId): VesselLivery {
  return VESSEL_LIVERIES[id];
}
