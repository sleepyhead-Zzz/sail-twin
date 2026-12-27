<div align="center">

<img src="./public/favicon.svg" width="96" height="96" alt="Vela-Sim logo" />

# Vela-Sim (`sail-twin`)

**Browser-native 3D Sailing Digital Twin — Quad-Mode Rapier Physics Simulation, Telemetry Replay, Training & Live Stream**

**English** | [简体中文](./README.zh-CN.md)

[![Live Demo](https://img.shields.io/badge/Live%20Demo-sail.sleepyhead.top-0ea5e9?style=flat-square&logo=cloudflareworkers&logoColor=white)](https://sail.sleepyhead.top)
[![Deploy to Cloudflare Workers](https://github.com/sleepyhead-Zzz/sail-twin/actions/workflows/deploy.yml/badge.svg)](https://github.com/sleepyhead-Zzz/sail-twin/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)](./LICENSE)
[![React 19](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=black)](https://react.dev)
[![Three.js](https://img.shields.io/badge/Three.js-R3F%20%2B%20Rapier-111827?style=flat-square&logo=threedotjs&logoColor=white)](https://threejs.org)

</div>

![Vela-Sim Golden Hour 3D Sailing Digital Twin](./docs/assets/hero-golden-hour.jpg)

## Overview

**Vela-Sim** is a pure client-side WebGL / WebAssembly sailing digital twin built with React 19, TypeScript, Vite 8, React Three Fiber, and Rapier 3D. Designed for interactive browser demonstration and engineering validation without requiring onboard hardware sensors, it unifies real-time 6-DOF sailing physics simulation, offline/live telemetry replay, tactical 2D/Polar analytics, and interactive harbor training drills in a single decoupled architecture with zero backend dependencies.

![Vela-Sim Pro Voyage Analytics & Polar Workbench](./docs/assets/workbench-view.jpg)

### Three Vessels

![7 m trainer, 11 m carbon racer and 13 m cruiser](./docs/assets/fleet.jpg)

### Weather and Views

|                                      Midday · 7 m trainer                                       |                                     Squall · 13 m cruiser                                      |
| :---------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------: |
|            ![7 m trainer under a clear midday sky](./docs/assets/midday-trainer.jpg)            |               ![13 m cruiser in driving rain](./docs/assets/squall-cruiser.jpg)                |
|                                   **Dusk · Training harbor**                                    |                                   **Golden hour · Cockpit**                                    |
| ![Lighthouse beam over the harbor breakwater at dusk](./docs/assets/harbor-dusk-lighthouse.jpg) | ![Helm wheel, plotter and carbon sails from the windward side](./docs/assets/cockpit-helm.jpg) |

![Regatta start line and committee boat](./docs/assets/regatta-committee-boat.jpg)

Every picture above is rendered live by the app.

## Key Features

- **Quad-Mode Closed Loop (Simulation / Replay / Training / Live)**
  - **Physics Simulation**: Lazily loaded Rapier 3D rigid-body hull driven by pure-TypeScript 8-component Gerstner wave buoyancy, hydrodynamic keel/rudder foils, aerodynamic mainsail/jib lift & drag, PD autopilot, and tack/gybe assist. Supports keyboard, gamepad, and touch-friendly on-screen helm/sheet controls.
  - **Replay & Live Telemetry**: Built-in deterministic 60s course track, offline **CSV / JSON / NMEA 0183 / GPX** file import with automatic column & per-field unit mapping (parsed off-main-thread in a Web Worker), live WebSocket stream client (`SignalK` / `JSON` / `NMEA-WS` plus offline simulated vessel feed), IndexedDB voyage library, and 3D ghost-fleet multi-vessel comparison.
  - **Training & Analytics Workbench**: Nearshore harbor & regatta training missions with automated 5-dimension scoring, lazily loaded 2D tactical chart with laylines, polar efficiency diagram, synchronized multi-channel time-series scrubbing, and printable localized debrief reports.
- **Photorealistic Coastal World, Vessel Craftsmanship & Regatta Assets**
  - **Four Weathers over a Reflective Sea**: Midday, golden hour, squall, and dusk each bring a panoramic cloud dome and pre-baked image-based light. The sea mirrors the hull, the clouds, and the sun's glitter path, with a V-shaped wake, dissolving foam, bow spray, and rain rings, framed by distant headlands and a cape lighthouse.
  - **Nearshore Harbor PBR & Night Lighting**: Granite stone breakwaters, weathered teak jetties, concrete piers, IALA channel buoys, a rotating red-and-white breakwater lighthouse beam, and vessel night navigation lights.
  - **Three Purpose-Built Vessels**: The 7 m trainer, 11 m carbon racer, and 13 m cruiser each have their own true-scale hull, deck hardware, and running sheets, with 3Di carbon / Dacron sail shaders, tell-tales, double-sided sail numbers, a masthead Windex, and an ensign. Cockpits carry the helm, a live binnacle compass, a plotter, and winches, seen from the windward side.
  - **Regatta Course 3D Assets**: Role-routed 9 m moored Race Committee launch (`committee-boat.glb`) with cuboid hull physics & yaw station-keeping, tall inflatable cylindrical racing marks (`race-mark.glb`), and steel harbor channel buoys (`buoy.glb`).
  - **Pure WebAudio Maritime SFX**: 5-layer procedural ocean ambience (wind, swell, bow wake, sail luffing, squall rain) plus 5 interactive SFX cues (airhorn, winch ratchet, tack/gybe sail snap, mark chime, collision thud) with zero external audio assets.
- **Smooth Rendering, Multi-Device Touch UX & First-Visit Guidance**
  - **Faster Without Looking Worse**: Batched hardware cuts the default chase view from 121 to 67 draw calls, and changing the weather compiles no new shaders. Desktops start at full native quality; only handhelds and machines that keep dropping frames are eased down, and a quality picked by hand is never changed.
  - **Zero-Loss Load Optimization**: Lazily split `TacticalChart2D`, `ProceduralSailboatModel`, `PhysicsWorld` (zero Rapier WASM download on replay/live first paint), and workbench modals/drawers keep the initial entry chunk lean (`index.js` `~320 kB` / `~98 kB` gzip). Only the current vessel is downloaded up front, behind a branded cover that lifts on the first rendered frame.
  - **Desktop, Tablet & Mobile Portrait Responsive**: Zero-wrap desktop broadcast header, compact `< 1024px` header with collapsible menu drawer, expandable 3-metric mobile HUD pill with strict panel mutual exclusion (`activeMobilePanel`), and `>= 44px` touch helm controls with press-and-hold rudder stepping.
  - **Non-Blocking Onboarding**: Glassmorphic first-visit welcome card with 3 one-click launch paths (30s Immersive Showcase, Take the Helm, Explore Replay), `localStorage` persistence, and unified top-layer `ModalDialog` + single-layer `Escape` stack integration.
- **60fps Zero-Re-Render Pipeline & Mechanically Enforced Architecture**
  - High-frequency physics/replay/live frames mutate pre-allocated channels (`TelemetryChannel`, `ForceChannel`, `CollisionChannel`, `LiveBuffer`, `MultiVesselChannel`) in place inside `useFrame` (zero allocations, zero React `setState` per frame). HUD widgets consume throttled snapshots at 10–15 Hz.
  - Strict six-layer unidirectional dependencies (`contracts → domain → adapters → store → scene / ui`) and `import/no-cycle` enforced by `.oxlintrc.json`, with pure SI internals (`m`, `m/s`, `rad`, `s`), bilingual `zh-CN` / `en` localization, and **unit and DOM test coverage**.

## Architecture

```text
src/
├── contracts/   # Single source of truth (types, constants, SI units, coordinates, pure i18n ports)
├── domain/      # Pure TypeScript sailing aero/hydrodynamics, foils, waves, course, training & polars
├── adapters/    # CSV / JSON / NMEA 0183 / GPX / Live WS, Web Worker, IndexedDB & report exporters
├── store/       # 5 Zustand slices & 60fps zero-allocation telemetry / force / collision / live channels
├── scene/       # Three.js / R3F / Drei / lazy Rapier 3D world, ocean/sail shaders, 5 cameras & audio
└── ui/          # Throttled HUD, Showcase/Pro controls, lazy 2D tactical chart, Polar & ModalDialog
```

## Quick Start

Requirements: **Node.js `>= 22.12`** (Node `24` recommended) and **`pnpm@12.21.0`**.

```bash
# Install dependencies
pnpm install

# Start local development server
pnpm dev

# Run full verification gate (format + lint + typecheck + unit & DOM tests)
pnpm check

# Build production static bundle (outputs to dist/)
pnpm build
```

## Deployment (Cloudflare Workers)

Vela-Sim builds into a static SPA (`dist/`, ~9 MB including lazily loaded Rapier WASM and 3D assets) and ships with [`wrangler.jsonc`](wrangler.jsonc), [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml), and [`public/_headers`](public/_headers) for zero-server deployment on **Cloudflare Workers Static Assets**.

If you fork this repository and want automatic deployments on push to `main`:

1. _(Optional)_ Change `"name"` in [`wrangler.jsonc`](wrangler.jsonc) if you want a custom Worker name (defaults to `sail-twin`).
2. Add two **Repository Secrets** under **Settings → Secrets and variables → Actions → Secrets**:
   - `CLOUDFLARE_API_TOKEN` — Custom API Token scoped to **Account → Workers Scripts → Edit**
   - `CLOUDFLARE_ACCOUNT_ID` — Your Cloudflare Account ID
3. Push to `main` (or trigger **Run workflow** manually) to deploy to `https://<worker-name>.<subdomain>.workers.dev`, then bind a custom domain in the Cloudflare Dashboard (**Workers & Pages → `sail-twin` → Settings → Domains & Routes → Add → Custom Domain**).
4. _(Optional — Global Edge Caching for 3D Assets)_ Cloudflare's default CDN cache extensions omit `.glb` and `.hdr` files (browser caching from `public/_headers` still works, while CDN edges re-fetch from origin). To enable global Cloudflare edge caching in 1 minute, add one **Cache Rule** in the Cloudflare Dashboard (**Caching → Cache Rules**):
   - **When incoming requests match**: URI Path starts with `/models/` **OR** URI Path starts with `/env/`
   - **Cache eligibility**: `Eligible for cache`
   - **Edge TTL**: `Use cache-control header if present` (respects `public/_headers`)

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — Quad-mode state machine, 6-layer dependency matrix, Store channels/slices, locked coordinates & physics, rendering/camera/audio & UI lazy-loading architecture
- [`docs/data-contract.md`](docs/data-contract.md) — Multi-source CSV/JSON/NMEA 0183/GPX/Live WS & Web Worker pipelines, `CanonicalTelemetryFrame` 20-field contract, shared derivation rules & storage/stream/localization ports
- [`docs/assets-spec.md`](docs/assets-spec.md) — Single source of truth for all 34 `public/` assets (`src/scene/assets.ts`), 4 weather visual anchors, `BOAT_NODE_NAMES` rig hierarchy & Blender `.glb` export checklist

## Asset Credits & Third-Party Notices

- `public/env/ocean_golden.hdr`: 1K golden-hour coastal sky HDRI from [Poly Haven](https://polyhaven.com/) (CC0).
- `public/textures/water_normal.webp`: Normal map converted from Three.js `waternormals.jpg` ([three.js](https://github.com/mrdoob/three.js), MIT License).
- `public/models/{trainer-7m,racer-11m,cruiser-13m}.glb`: Three hulls generated in Blender 5.3 by [`scripts/blender`](scripts/blender); a lazy procedural boat remains as the fallback if a `.glb` file is absent.
- `public/models/{committee-boat,race-mark,buoy}.glb`: Regatta and harbor PBR models made in Blender. All models use high-precision Meshopt compression, with no triangles removed and textures untouched.
- `public/textures/` (18 seamless `.webp` textures): 4 panoramic weather cloud domes (`sky_clouds_*.webp`), 3Di carbon sailcloth (`sail_carbon.webp`), 10 nearshore harbor & lighthouse PBR maps (`harbor_stone_*`, `harbor_timber_*`, `harbor_concrete_*`, `lighthouse_tower_*`), plus tileable `water_normal.webp`, `sea_foam.webp`, and `sail_weave.webp`.

## License

Released under the [MIT License](./LICENSE).
