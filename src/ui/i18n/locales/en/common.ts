import { SHARED_COLLISION_KIND_LABELS, SHARED_VESSEL_LABELS } from "../../sharedLabels";

export const enCommon = {
  app: {
    title: "vela-sim — Sailing Digital Twin",
  },
  common: {
    colon: ": ",
    chunkLoadFailed: "Panel failed to load",
    retry: "Retry",
  },
  mode: {
    label: "Mode",
    replay: "Replay",
    simulation: "Simulation",
    training: "Training",
    live: "Live",
  },
  physics: {
    loading: "Loading physics engine…",
    error: "Physics engine failed to load",
    returnToReplay: "Return to Replay",
  },
  source: {
    builtin: "Built-in",
    recorded: "Recorded",
    "imported-csv": "CSV",
    "imported-json": "JSON",
    "imported-nmea": "NMEA",
    "imported-gpx": "GPX",
    none: "No track",
    switchTrack: "Switch active track",
  },
  vessel: SHARED_VESSEL_LABELS.en,
  collisionKind: SHARED_COLLISION_KIND_LABELS.en,
  side: {
    port: "PORT",
    starboard: "STBD",
    center: "LEVEL",
    portShort: "P",
    starboardShort: "S",
  },
  weather: {
    midday: "Midday",
    golden: "Golden",
    squall: "Squall",
    dusk: "Dusk",
  },
  tour: {
    badge: "30s Showcase Tour",
    prev: "Prev",
    next: "Next",
    pause: "Pause",
    resume: "Resume",
    exit: "Exit (Esc)",
    act1Title: "Golden Hour · 3D Aerodynamic Flow & Real Physics Forces",
    act1Desc:
      "Live airflow ribbons hug the cambered sails while real-time cyan drive, amber heel, and emerald keel vectors show how sailboats beat the wind.",
    act2Title: "America's Cup Dual-Boat Debrief & Polar Analytics",
    act2Desc:
      "Compare two boats side-by-side in 3D, 2D chart, Polar diagram with No-Go Zone, and interactive multi-channel telemetry curves.",
    act3Title: "Real-Time Vessel Digital Twin Stream",
    act3Desc:
      "Offline 5 Hz vessel feed runs the exact Signal K / NMEA WebSocket pipeline with live 2D tactical plotting and zero hardware required.",
    act4Title: "Storm Harbor Approach · Rotating Lighthouse & Dusk COLREGs",
    act4Desc:
      "Enter the granite breakwater channel through rain squalls with Coach Ghost guidance, then transition to dusk with sweeping lighthouse beams and COLREGs lights.",
  },
  onboarding: {
    title: "Welcome to Vela-Sim",
    subtitle: "Browser-native 3D sailing digital twin — choose where to start:",
    close: "Dismiss quick guide",
    tourTitle: "30s Immersive Showcase",
    tourDesc: "Auto-guided 4-act highlight reel with ocean audio",
    simTitle: "Take the Helm",
    simDesc: "Live physics simulation with 3D airflow & No-Go Arc",
    exploreTitle: "Explore Replay",
    exploreDesc: "Stay on the golden-hour voyage and browse freely",
    hintDesktop: "Drag sea to orbit · Scroll to zoom",
    hintTouch: "Drag with 1 finger to orbit · Pinch to zoom",
  },
  scene: {
    loading: "Loading 3D vessel…",
    unavailableTitle: "3D view unavailable",
    unavailableBody:
      "The scene could not start, most often because WebGL 2 is off. Turn on hardware acceleration, or open the page in a current version of Chrome, Edge, Firefox or Safari. Telemetry still works.",
    contextLostTitle: "WebGL context lost",
    contextLostBody:
      "Waiting for the browser to restore the 3D view automatically. If it does not resume shortly, reload the renderer below.",
    reload3d: "Reload 3D view",
  },
} as const;
