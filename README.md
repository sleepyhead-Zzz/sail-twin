<div align="center">

# Vela-Sim (`sail-twin`)

**Browser-native 3D Sailing Digital Twin — Dual-Mode Rapier Physics Simulation & Multi-Source Telemetry Replay**

**English** | [简体中文](./README.zh-CN.md)

[![Live Demo](https://img.shields.io/badge/Live%20Demo-sail.sleepyhead.top-0ea5e9?style=flat-square&logo=cloudflarepages&logoColor=white)](https://sail.sleepyhead.top)
[![Deploy to Cloudflare Pages](https://github.com/sleepyhead-Zzz/sail-twin/actions/workflows/deploy.yml/badge.svg)](https://github.com/sleepyhead-Zzz/sail-twin/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)](./LICENSE)
[![React 19](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=black)](https://react.dev)
[![Three.js](https://img.shields.io/badge/Three.js-R3F%20%2B%20Rapier-111827?style=flat-square&logo=threedotjs&logoColor=white)](https://threejs.org)

</div>

![Vela-Sim Golden Hour 3D Sailing Digital Twin](./docs/assets/hero-golden-hour.jpg)

## Overview

**Vela-Sim** is a pure client-side WebGL / WebAssembly sailing digital twin built with React 19, TypeScript, Vite 8, React Three Fiber, and Rapier 3D. It unifies real-time 6-DOF sailing physics simulation, offline/live telemetry replay, tactical 2D/Polar analytics, and interactive harbor training drills directly in the browser with zero backend dependencies.

![Vela-Sim Pro Voyage Analytics & Polar Workbench](./docs/assets/workbench-view.jpg)

## Key Features

- **Dual-Mode Closed Loop (Simulation + Replay / Training / Live)**
  - **Physics Simulation**: Rapier 3D rigid-body hull driven by pure-TypeScript multi-component Gerstner wave buoyancy, hydrodynamic keel/rudder forces, aerodynamic mainsail/jib lift & drag, and PD autopilot. Supports keyboard, gamepad, and on-screen helm/sheet controls.
  - **Replay & Live Telemetry**: Built-in deterministic 60s course track, offline CSV / JSON / GPX import with automatic column & unit mapping (parsed off-main-thread in a Web Worker), live WebSocket/NMEA stream client, IndexedDB voyage library, and 3D ghost-fleet multi-vessel comparison.
  - **Training & Analytics Workbench**: Nearshore harbor training missions with automated scoring, 2D tactical chart with laylines, polar efficiency diagram, synchronized multi-channel time-series scrubbing, and printable debrief reports.
- **Realistic Coastal Rendering & AR Overlays**
  - Golden Hour HDRI environment lighting, 4 weather/time-of-day presets (Midday / Golden / Squall / Dusk), multi-tier ocean shader, bow spray & stern foam wake, procedural camber/luffing sail shader, and toggleable 3D airflow streamlines, force vectors, and no-go bow arcs.
- **60fps Zero-Re-Render Telemetry Pipeline**
  - High-frequency physics/replay frames mutate a pre-allocated `liveFrame` and fixed-capacity `RingBuffer` in place inside `useFrame` (zero allocations, zero React `setState` per frame). HUD widgets consume throttled snapshots at 10–15 Hz.
- **Mechanically Enforced Six-Layer Architecture**
  - Strict unidirectional dependencies (`contracts → domain → adapters → store → scene / ui`) and `import/no-cycle` enforced by `.oxlintrc.json`. All internal physics runs in SI units (`m`, `m/s`, `rad`, `s`); messy external input is normalized once at the `src/adapters/` boundary.
- **Bilingual UI**: Built-in Simplified Chinese (`zh-CN`) and English (`en`) localization with static anti-leakage verification.

## Architecture

```text
src/
├── contracts/   # Single source of truth (types, constants, units, coordinates, i18n keys)
├── domain/      # Pure TypeScript sailing aerodynamics, hydrodynamics, Gerstner waves & polars
├── adapters/    # CSV / JSON / GPX / NMEA parsers, Web Worker, IndexedDB & report exporters
├── store/       # Zustand low-frequency control state & 60fps RingBuffer telemetry channel
├── scene/       # Three.js / R3F / Drei / Rapier 3D world, ocean/sail shaders & camera rig
└── ui/          # Throttled HUD, Showcase/Pro controls, 2D tactical chart & Polar workbench
```

## Quick Start

Requirements: **Node.js `>= 22.12`** (Node `24` recommended) and **`pnpm@12.21.0`**.

```bash
# Install dependencies
pnpm install

# Start local development server
pnpm dev

# Run full verification gate (format + lint + typecheck + 600+ unit & DOM tests)
pnpm check

# Build production static bundle (outputs to dist/)
pnpm build
```

## Deployment (Cloudflare Pages)

Vela-Sim builds into a static SPA (`dist/`, ~8 MB including inlined Rapier WASM and 3D assets) and ships with [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) and [`public/_headers`](public/_headers) for zero-server deployment on Cloudflare Pages.

If you fork this repository and want automatic deployments on push to `main`:

1. Create an empty Direct Upload **Cloudflare Pages** project (default name: `sail-twin`).
2. Add two **Repository Secrets** under **Settings → Secrets and variables → Actions → Secrets**:
   - `CLOUDFLARE_API_TOKEN` — Custom API Token scoped to **Account → Cloudflare Pages → Edit**
   - `CLOUDFLARE_ACCOUNT_ID` — Your Cloudflare Account ID
3. _(Optional)_ If your Cloudflare Pages project uses a different name, set the **Repository Variable** `CLOUDFLARE_PAGES_PROJECT` under **Actions → Variables** (defaults to `sail-twin`).

## Documentation

- [`docs/project-brief.md`](docs/project-brief.md) — Project goals, visual anchor & `.glb` asset specification
- [`docs/architecture.md`](docs/architecture.md) — Dual-mode data flow, coordinate systems, Euler conventions & model rig interface
- [`docs/data-contract.md`](docs/data-contract.md) — `RawTelemetryRecord` → `CanonicalTelemetryFrame` contract & derivation rules
- [`docs/roadmap.md`](docs/roadmap.md) — Iterative slices & verification criteria

## Asset Credits & Third-Party Notices

- `public/env/ocean_golden.hdr`: 1K golden-hour coastal sky HDRI from [Poly Haven](https://polyhaven.com/) (CC0).
- `public/textures/water_normal.webp`: Normal map converted from Three.js `waternormals.jpg` ([three.js](https://github.com/mrdoob/three.js), MIT License).
- `public/models/sailboat.glb` & `public/models/buoy.glb`: 3D mesh assets generated and calibrated for real-time WebGL PBR rendering; the scene also includes procedural geometry fallbacks if `.glb` files are absent.
- `public/textures/foam_noise.webp` & `public/textures/sail_weave.webp`: Procedurally synthesized tileable textures.

## License

Released under the [MIT License](./LICENSE).
