import type { VesselProfileId } from "@/contracts";
import { MODEL_ASSETS } from "../assets";
import type { Point } from "./sailGeometry";

/** One end-to-end run of cordage: clew, lead block, winch or cleat. Starboard side; port mirrors it. */
export interface SheetLead {
  readonly leadBlock: Point;
  readonly winch: Point;
}

/** Where animated and light-emitting fittings sit on a hull, in metres from BoatRoot. */
export interface RigFittings {
  /** Wheel hubs, one per helm. Empty on tiller-steered boats. */
  readonly wheels: readonly Point[];
  readonly wheelRadiusM: number;
  readonly ensign: Point;
  readonly ensignScale: number;
  readonly mastheadY: number;
  /** Starboard side light; port mirrors it. */
  readonly sideLight: Point;
  readonly sternLight: Point;
  readonly cockpitLight: Point;
  readonly jibSheet: SheetLead;
  /** Boom block, in BoomPivot space, then the deck ends of the mainsheet. */
  readonly boomBlock: Point;
  readonly mainsheetDeck: readonly Point[];
}

/** Hull extents that the sea, wake, spray and shadows need. All at true scale. */
export interface HullFootprint {
  readonly halfLengthM: number;
  readonly halfBeamM: number;
  readonly freeboardM: number;
  /** Stem and transom at the waterline. */
  readonly stemZM: number;
  readonly transomZM: number;
  readonly transomHalfBeamM: number;
}

/** Sail corners that the spars of a hull allow. */
export interface RigCut {
  readonly mastTopY: number;
  readonly forestayTopY: number;
  readonly boomLengthM: number;
  readonly mainHeadChordM: number;
  readonly mainRoachM: number;
  /** Jib clew above and abaft the forestay tack. */
  readonly jibClew: readonly [upM: number, aftM: number];
}

export interface VesselVisual {
  readonly modelUrl: string;
  readonly hull: HullFootprint;
  readonly rig: RigCut;
  readonly fittings: RigFittings;
  /** Cockpit camera on the starboard side: eye, then what it looks at. Port mirrors both. */
  readonly cockpitEye: Point;
  readonly cockpitFocus: Point;
}

/** Mirrors the lines plans in scripts/blender/build_vessels.py. Models are authored in true metres. */
export const VESSEL_VISUALS: Readonly<Record<VesselProfileId, VesselVisual>> = {
  "trainer-7m": {
    modelUrl: MODEL_ASSETS.trainer7mGlb,
    hull: {
      halfLengthM: 3.5,
      halfBeamM: 1.01,
      freeboardM: 0.78,
      stemZM: -3.33,
      transomZM: 3.5,
      transomHalfBeamM: 0.62,
    },
    rig: {
      mastTopY: 9.75,
      forestayTopY: 8.75,
      boomLengthM: 3,
      mainHeadChordM: 0.42,
      mainRoachM: 0.36,
      jibClew: [0.62, 2.56],
    },
    fittings: {
      wheels: [],
      wheelRadiusM: 0,
      ensign: [0.55, 0.8, 3.36],
      ensignScale: 0.62,
      mastheadY: 9.79,
      sideLight: [0.17, 1.37, -3.33],
      sternLight: [-0.46, 1.27, 3.42],
      cockpitLight: [0, 0.95, 0.35],
      jibSheet: { leadBlock: [0.82, 0.86, 0.16], winch: [0.8, 0.86, 0.92] },
      boomBlock: [0, -0.08, 1.88],
      mainsheetDeck: [
        [-0.03, 0.66, 1.35],
        [0.03, 0.66, 1.35],
      ],
    },
    cockpitEye: [0.72, 1.56, 3.0],
    cockpitFocus: [0.2, 1.45, -1.6],
  },
  "racer-11m": {
    modelUrl: MODEL_ASSETS.racer11mGlb,
    hull: {
      halfLengthM: 5.5,
      halfBeamM: 1.56,
      freeboardM: 1.15,
      stemZM: -5.31,
      transomZM: 5.5,
      transomHalfBeamM: 0.95,
    },
    rig: {
      mastTopY: 14.35,
      forestayTopY: 13.75,
      boomLengthM: 4.85,
      mainHeadChordM: 0.62,
      mainRoachM: 0.5,
      jibClew: [0.95, 4.02],
    },
    fittings: {
      wheels: [
        [-0.72, 1.35, 3.72],
        [0.72, 1.35, 3.72],
      ],
      wheelRadiusM: 0.47,
      ensign: [1.08, 1.17, 5.36],
      ensignScale: 0.9,
      mastheadY: 14.39,
      sideLight: [0.19, 1.88, -5.32],
      sternLight: [-0.99, 1.74, 5.42],
      cockpitLight: [0, 1.5, 2.5],
      jibSheet: { leadBlock: [1.272, 1.3, 0.139], winch: [1.105, 1.43, 2.74] },
      boomBlock: [0, -0.13, 3.1],
      mainsheetDeck: [
        [-0.04, 0.68, 2.35],
        [0.04, 0.68, 2.35],
      ],
    },
    cockpitEye: [1.02, 2.18, 4.85],
    cockpitFocus: [0.42, 1.98, -1.4],
  },
  "cruiser-13m": {
    modelUrl: MODEL_ASSETS.cruiser13mGlb,
    hull: {
      halfLengthM: 6.5,
      halfBeamM: 1.88,
      freeboardM: 1.45,
      stemZM: -6.3,
      transomZM: 6.5,
      transomHalfBeamM: 1.05,
    },
    rig: {
      mastTopY: 17.3,
      forestayTopY: 16.35,
      boomLengthM: 5.25,
      mainHeadChordM: 0.26,
      mainRoachM: 0.36,
      jibClew: [1.35, 4.95],
    },
    fittings: {
      wheels: [
        [-0.86, 1.6, 4.72],
        [0.86, 1.6, 4.72],
      ],
      wheelRadiusM: 0.52,
      ensign: [1.3, 1.47, 6.32],
      ensignScale: 1.1,
      mastheadY: 17.35,
      sideLight: [0.19, 2.26, -6.32],
      sternLight: [-1.24, 2.05, 6.42],
      cockpitLight: [0, 1.95, 3.0],
      jibSheet: { leadBlock: [1.509, 1.62, 0.007], winch: [1.325, 1.79, 3.74] },
      boomBlock: [0, -0.15, 2.84],
      mainsheetDeck: [
        [-0.05, 0.86, 2.25],
        [0.05, 0.86, 2.25],
      ],
    },
    cockpitEye: [1.2, 2.62, 5.95],
    cockpitFocus: [0.62, 2.35, -1.6],
  },
};

export function getVesselVisual(id: VesselProfileId): VesselVisual {
  return VESSEL_VISUALS[id];
}

/** Fittings for the 11 m procedural stand-in, which is shown only when a model cannot be loaded. */
export const PROCEDURAL_FITTINGS: RigFittings = {
  wheels: [[0, 1.38, 3.35]],
  wheelRadiusM: 0.46,
  ensign: [0.92, 1.24, 5.12],
  ensignScale: 1,
  mastheadY: 15.05,
  sideLight: [0.3, 1.42, -5.1],
  sternLight: [0, 1.28, 5.3],
  cockpitLight: [0, 1.55, 2.35],
  jibSheet: { leadBlock: [1.3, 1.16, 0.6], winch: [1.16, 1.12, 2.48] },
  boomBlock: [0, 0, 3.4],
  mainsheetDeck: [
    [-0.04, 0.75, 2.95],
    [0.04, 0.75, 2.95],
  ],
};
