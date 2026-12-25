# vela-sim 架构规格：四模数据流、分层约束与渲染管线

本文为 `vela-sim`（`sail-twin`）的唯一实时技术架构说明，与 `src/contracts/`、`src/store/`、`src/domain/`、`src/scene/`、`src/ui/` 及 `.oxlintrc.json` **1:1 保持同步**。运行期与类型层的唯一 SSOT 归属 `src/contracts/`；文档与代码出现分歧时以源码核对并同轮修正，不允许单侧漂移。

---

## 1. 四模式状态机与数据流

应用支持 **`replay` / `simulation` / `training` / `live`** 4 种运行模式（`AppMode`，默认 `replay`），共享同一条 60fps 零分配遥测主通道 `telemetryChannel`，使 3D 船体、相机、海面、尾迹、音效与节流 HUD 在所有模式下零分支复用。

```mermaid
flowchart TD
  subgraph M1["simulation / training（懒加载 Rapier 物理驱动）"]
    S1["useAppStore（5 Slices）<br/>wind / windVariation / current / seaState<br/>controls / reefLevel / autopilot / vesselProfileId"]
    S2["src/domain 纯 TS 物理内核<br/>8 分量 Gerstner 波场 + 8 站浮力 + foils(龙骨/舵)<br/>主前帆气动 + 稳性曲线 + 自动舵 PD / 转向辅助"]
    S3["PhysicsRig（React.lazy）→ PhysicsWorld + simulationStepper<br/>Rapier 6DOF addForce(N) / addTorque(N·m)"]
    S1 --> S2 -->|"ForceTorqueResult"| S3
    S3 -->|"就地写入"| TC["telemetryChannel（liveFrame + RingBuffer）"]
    S3 -.->|"isRecording"| REC["recordingBuffer → TelemetryDataset"]
    S3 -->|"碰撞 / 受力"| AUX["collisionChannel + forceChannel"]
  end

  subgraph M2["replay（无 Rapier WASM 加载）"]
    R1["TelemetryDataset.frames"] --> R2["ReplayDriver<br/>按 playback.timeSec 最短弧插值"] --> TC
    R2 -->|"多船对比 / 幽灵船"| MV["multiVesselChannel（最多 6 槽）"]
  end

  subgraph M3["live（无 Rapier WASM 加载）"]
    L1["TelemetryStreamPort<br/>simulated / signalk / json / nmea-ws"] --> L2["liveBuffer（抖动缓冲 + 有界外推）"]
    L2 --> L3["LiveDriver 60fps 插值采样"] --> TC
  end

  TC --> TH["useThrottledTelemetry（默认 12Hz）"] --> UI["src/ui（HUD / 2D 海图 / Polar / 复盘工作台）"]
  TC -.->|"60fps 只读零重渲染"| SC["ArticulatedRig / BoatCameraRig / OceanSurface<br/>WakeAndSpray / OceanAudio / AR 覆盖层"]
```

### 模式切换精确转换表（对齐 `src/store/useAppStore.ts`）

| 入口 / 迁移                                       | 目标模式     | 核心状态语义（均会先执行 `forceChannel.clear()` 与 `trainingHudCollapsed: false`）                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setMode("replay")` / `enterReplay()`             | `replay`     | 由 `resolveReplayDataset(state)` 选取目标数据集（优先 `preferredReplayDatasetId` / `recordedDataset` / `activeDataset` / `builtinDataset`），更新 `activeDataset` / `activeDatasetMeta` 与 `playback`（保留 `loop`，归零 `timeSec`，`isPlaying = false`）；置 `isRecording = false`、`handoffPose = null`、`autopilot = DEFAULT_AUTOPILOT_STATE`、`maneuverAssist = null` |
| `setMode("simulation")` / `enterSimulation(opts)` | `simulation` | 暂停回放（`playback.isPlaying = false`，保留 `timeSec` / `speed`）；若未显式传入 `opts.handoffPose` 且 `telemetryChannel.size > 0`，从 `liveFrame` 快照交接 `handoffPose` 与 `wind`（否则 `handoffPose = null`、不伪造位姿）；可选覆写 `wind` / `seaState`；清空 `maneuverAssist`。重复 `setMode("simulation")` 仅压回残留 `isPlaying = true`，其余幂等                   |
| `setMode("training")` / `enterTraining(opts)`     | `training`   | 走同一 `buildSimulationTransition(..., { mode: "training" })` 物理交接语义；通常由 `trainingController` 注入任务专属 `handoffPose` / `wind` / `seaState` / `activeCourse` / `vesselProfileId`                                                                                                                                                                             |
| `setMode("live")` / `enterLive()`                 | `live`       | 清空 `multiVesselChannel.clearAll()`，暂停回放（`playback.isPlaying = false`），置 `isRecording = false`、`handoffPose = null`、`autopilot = DEFAULT_AUTOPILOT_STATE`、`maneuverAssist = null`                                                                                                                                                                            |
| `requestSimReset()`（`simSlice`）                 | 保持当前模式 | 递增 `simResetVersion`，清空 `handoffPose` / `maneuverAssist`，将 `autopilot` 复位为 `DEFAULT_AUTOPILOT_STATE`；**唯一显式回原点动作**                                                                                                                                                                                                                                    |

### 懒加载 Rapier 物理壳（`PhysicsRig` → `PhysicsWorld` + `simulationStepper`）

- `src/scene/physics/PhysicsRig.tsx` **绝不静态导入 `@react-three/rapier`**；仅当 `mode === "simulation" || mode === "training"` 时通过 `React.lazy(() => import("./PhysicsWorld"))` 按需拉取 Rapier WASM 分包（`rapier-*.js`），确保首屏 `replay` 与 `live` 模式零 WASM 下载。
- 状态机 `physicsEngineStatus`（`"idle" | "loading" | "ready" | "error"`）驱动顶栏下方非阻塞 `PhysicsEngineStatusPill`。
- 纯 60Hz 固定步长仿真步进器抽离至 `src/scene/physics/simulationStepper.ts`（`STEP_SEC`、风浪耦合、多船步进与力矢量发布），`PhysicsWorld.tsx` 负责 Rapier `<Physics>`、船体/浮标（`TetheredBuoyBody`）/港口障碍刚体碰撞体装配与 `collisionChannel` 上报。

---

## 2. 六层单向依赖矩阵与机械门禁（`.oxlintrc.json`）

`.oxlintrc.json` 开启全局 `import/no-cycle: "error"`，并对六层目录与双入口实施精确 `no-restricted-imports` 拦截：

| 目录 / 文件        | 允许内部依赖                            | 允许外部框架                                                                              | 机械禁止                                                                                                     |
| ------------------ | --------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `src/contracts/**` | 无                                      | 无                                                                                        | 一切内部层与 `react` / `three` / `zustand` / `i18next` / `postprocessing` / `@react-three/*` / `@dimforge/*` |
| `src/domain/**`    | `contracts`                             | 无                                                                                        | `adapters` / `store` / `scene` / `ui` / `App` / `main` 及一切框架包                                          |
| `src/adapters/**`  | `contracts` `domain`                    | 无                                                                                        | `store` / `scene` / `ui` / `App` / `main` 及一切框架包                                                       |
| `src/store/**`     | `contracts`                             | `zustand`（`useThrottledTelemetry.ts` 额外允许 `react`）                                  | `domain` / `adapters` / `scene` / `ui` / `App` / `main`、`three`、`i18next`、`postprocessing`                |
| `src/scene/**`     | `contracts` `domain` `store`            | `react` / `three` / `@react-three/*` / `@dimforge/*` / `postprocessing` / `react-i18next` | `adapters` / `ui` / `App` / `main`                                                                           |
| `src/ui/**`        | `contracts` `domain` `adapters` `store` | `react` / `i18next` / `react-i18next`                                                     | `scene` / `App` / `main`、`three` / `three-stdlib` / `postprocessing` / `@react-three/*` / `@dimforge/*`     |
| `src/App.tsx`      | `contracts` `scene` `ui`（薄组合根）    | `react`                                                                                   | `domain` / `adapters` / `store` / `three` / `zustand` / `i18next` / `postprocessing`                         |
| `src/main.tsx`     | `@/App`、`@/ui/i18n`、`./index.css`     | `react` / `react-dom`                                                                     | `contracts` / `domain` / `adapters` / `store` / `scene` / 非 `ui/i18n` 的 `ui/*` 及框架越界                  |

**国际化分层净化**：`src/contracts/i18n.ts` 仅保留纯类型（`AppLocale`、内置 ID 联合、任务/评分键、`SharedUnitLabels`、`SharedReportStrings`、`ReportLocalizer` 端口）与 `normalizeLocale`，零自然语言文案；全部中英双语词典位于 `src/ui/i18n/`（`locales/{en,zh-CN}/{common,hud,workbench,training}.ts` + `sharedLabels*.ts`），通过 `createReportLocalizer(locale)` 将 `ReportLocalizer` 注入 `src/adapters/report/`。

---

## 3. Store 架构：8 通道模块与 5 Zustand Slices（`src/store/`）

### 8 个状态/数据通道模块（`src/store/index.ts`）

| 模块                       | 职责                                                                       | 读写频率与约定                                                            |
| -------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `useAppStore.ts`           | 低频控制态、模式切换协调与 UI 开关（组合 5 个 Slice）                      | 事件驱动；严禁在 `useFrame` 内写                                          |
| `telemetryChannel.ts`      | 60fps 主遥测通道：就地写入 `liveFrame` + 600 帧定容 `RingBuffer`           | 60fps 写/读；暴露 `.version` / `.size` / `.capacity`                      |
| `useThrottledTelemetry.ts` | React 节流采样 Hook（默认 `12Hz`），比对 `channel.version` 后浅拷贝快照    | 10–15Hz 驱动 HUD 与实时曲线                                               |
| `forceChannel.ts`          | 60fps 零分配受力分解通道（帆推力、帆侧力、龙骨侧力、表观风）               | 60fps 写/读；暴露 `.version` / `.live`                                    |
| `collisionChannel.ts`      | 64 槽定容物理碰撞事件环（`buoy` / `dock` / `breakwater` / `boundary`）     | 物理回调 `pushFields` 写入；暴露 `.version` / `.size` / `drain()`         |
| `liveBuffer.ts`            | 32 槽实时流抖动插值缓冲（支持最短弧角插值与 `<= 1.5s` 有界航位外推）       | 实时流 `push()` + 60fps `sampleInterpolated()`；暴露 `.version` / `.size` |
| `multiVesselChannel.ts`    | 最多 6 槽多船/幽灵船位姿通道（`MAX_COMPARISON_VESSELS = 6`）               | 60fps `updateSlotPose()`；暴露 `.version` / `forEachActive()`             |
| `recordingBuffer.ts`       | 仿真录制缓冲（默认最小步进 `0.05s`，上限 `RECORDING_MAX_FRAMES = 12_000`） | 物理步进写入；满容通过 `queueMicrotask` 异步触发 `onAutoStop`             |

### 5 个 Zustand Slice（`src/store/slices/`）

1. **`simSlice.ts`**：`wind`、`windVariation`、`current`、`seaState`、`windWaveCoupled`、`controls`、`reefLevel`（`0 | 1 | 2`）、`autopilot`、`vesselProfileId`、`weatherPreset`、`physicsEngineStatus`、`maneuverAssist`、`simResetVersion`。
2. **`replaySlice.ts`**：`playback`（含单调 `seekGeneration`）、`datasetRegistry`、`activeDataset` / `activeDatasetMeta`、`builtinDataset`、`recordedDataset`、`preferredReplayDatasetId`、`comparisonTracks`、`ghostDatasetId`、`isRecording`。
3. **`trainingSlice.ts`**：`activeCourse`、`customCourses`、`activeMissionId`、`missionStatus`、`activeScorecard`、`scorecardHistory`。
4. **`liveSlice.ts`**：`liveStatus`、`liveConfig`、`liveStats`、`resetLiveSession`。
5. **`uiSlice.ts`**：`viewMode`（`"showcase" | "pro"`）、`showcaseTour*`、`graphicsQuality` / `graphicsQualityLocked` / `renderScale`、`sceneReady`、`cameraPreset`、`layers`（8 个 3D/HUD 图层开关；切换 `viewMode` 时套用 `VIEW_MODE_LAYERS`：领航视图收起气流、船首弧线与 2D 海图，专家视图全部展开）、`audioEnabled` / `audioVolume` / `audioStatus`、`speedUnit`、`magneticVariationRad`（纯 SI 弧度，钳位 `[-π/6, π/6]`）、`presentationMode`、弹窗互斥（`closeAllModals`），以及**移动端单槽互斥 `activeMobilePanel`**（`"hud" | "chart" | "sim" | "voyages" | "analytics" | null`，经 `setActiveMobilePanel` / `toggleMobilePanel` 同步联动 `tacticalChartOpen` / `voyageLibraryOpen` / `analyticsDrawerOpen`）。

---

## 4. 锁定坐标系、欧拉序、符号约定与纯 TS 物理域（`src/domain/`）

### 4.1 坐标系与单位制

- **世界系（Three.js / Rapier 原生右手 Y-Up）**：`+X = 东(East)`，`+Y = 上(Up)`（平均海平面 MSL `y = 0`），`-Z = 北(North)`。右手校验：`(+X) × (+Y) = (+Z)`（南）。
- **船体局部系（中立位姿船头朝北）**：船头 Bow = `-Z_local`，船尾 Stern = `+Z_local`，右舷 Starboard = `+X_local`，左舷 Port = `-X_local`，桅顶 = `+Y_local`。
- **纯 SI 铁律**：`contracts` / `domain` / `store` / `scene` 内部全量 SI（`m`、`m/s`、`rad`、`s`、`N`、`N·m`、`rad/s`），含 `magneticVariationRad`、`sailingStory` 与 `CoachingCue`。`KNOTS_TO_MPS = 1852 / 3600 = 0.5144444444444445`、`METERS_PER_NM = 1852`、`MPS_TO_KMH = 3.6`、`DEG_TO_RAD = π/180` 唯一定义在 `src/contracts/coordinates.ts`（同时提供 `normalizeAngle2Pi` / `normalizeAnglePi` / `shortestAngleDelta`）。

### 4.2 内旋 `YXZ` 欧拉序与唯一转换器

```
R = R_y(-headingRad) · R_x(+pitchRad) · R_z(-rollRad)
new THREE.Euler(euler.x, euler.y, euler.z, euler.order)  // x=+pitchRad, y=-headingRad, z=-rollRad, order="YXZ"
```

唯一实现位于 `src/domain/coordinates.ts` 的 `AttitudeConverter`（`toEulerYXZ` / `fromEulerYXZ`），与 `forward_h = (sin h, 0, -cos h)`、`starboard_h = (cos h, 0, sin h)` 严格配套并通过 Vitest 往返断言。

### 4.3 风、帆、舵、浪物理符号一致性表

| 量                                     | 取值域               | 锁定语义                                                                                               |
| -------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------ |
| `headingRad`                           | `[0, 2π)`            | 自北顺时针罗经角（`0 = 北 -Z`，`π/2 = 东 +X`），`rotation.y = -headingRad`                             |
| `pitchRad` / `rollRad`                 | `[-π/2, +π/2]`       | `pitchRad > 0` 船头上仰（`rotation.x = +pitchRad`）；`rollRad > 0` 右舷横倾（`rotation.z = -rollRad`） |
| `trueWindDirRad`                       | `[0, 2π)`            | 气象 **COMING FROM** 来风罗经角：`v_wind = (-V_tw · sin θ, 0, +V_tw · cos θ)`                          |
| `apparentWindAngleRad`                 | `[-π, +π]`           | 相对船头来风角：`0` 正顶风，`+` 右舷来风（Starboard tack），`-` 左舷来风（Port tack）                  |
| `mainSailAngleRad` / `jibSailAngleRad` | `[-π/2, +π/2]`       | 相对 `+Z_local` 偏转：`+` 摆向右舷，`boomPivot.rotation.y = +mainSailAngleRad`                         |
| `rudderAngleRad`                       | `[-0.6109, +0.6109]` | `±35°`（`MAX_RUDDER_RAD`）；`+` 右转（`headingRad` 增大），`rudderPivot.rotation.y = +rudderAngleRad`  |
| `SeaStateParams.waveDirRad`            | `[0, 2π)`            | 与真风同构的 **COMING FROM** 浪来向；传播方向 `(-sin θ, 0, +cos θ)`                                    |
| `CurrentParams.setDirRad`              | `[0, 2π)`            | 海流流向 **TOWARD** 罗经方位（`0` 向北流）                                                             |

**核心物理不变量**：右舷来风（`AWA > 0`）⟹ 帆桁吹向左舷（`mainSailAngleRad < 0`）且船向左舷横倾（`rollRad < 0`）。

### 4.4 `src/domain/` 物理与业务模块图谱

- **水动力与波场**：
  - `waves.ts`：8 分量深水 Gerstner 频谱（全局陡度上限 `MAX_WAVE_STEEPNESS = 0.62` 保证 `det J > 0`）+ 3 步 2D Newton 零分配求逆（高程、坡度、3D 轨道速度、`crestFactor`）+ `deriveSeaStateFromWind`；与 GPU `src/scene/ocean/waveUniforms.ts` 同源。
  - `buoyancy.ts`：8 水线浮力站采样、Froude-Krylov 波面法向坡度推力、吃水衰减轨道水流速度与稳性回复力矩（`GM` / `GZ_max` / `AVS`）。
  - `foils.ts`：合并后的龙骨（`keel` 横向阻力与流体阻尼）与舵叶（`rudder` 舵效偏航力矩）模型，均基于相对水流速度 `v_boat - v_water` 计算。
  - `sail.ts` & `wind.ts` & `environment.ts`：独立主帆/前帆升阻力与填满/失风（`SailAerodynamicState`）、缩帆系数（`reefLevel 0/1/2`）、确定性阵风与风向摆动（`WindVariationParams`）、海流叠加与 VMG 计算。
  - `hydrodynamics.ts`：聚合输出世界系 `ForceTorqueResult`（`forceWorld` `N`、`torqueWorld` `N·m`、`submersionRatio`、`sailState`），直喂 Rapier `addForce` / `addTorque` 零换算。
  - `autopilot.ts` & `maneuverAssist.ts`：PD 自动舵（`heading` / `awa` 模式）与一键换舷/顺风换舷辅助（`tack` / `gybe`）。
- **多船型（`vessels.ts`）**：3 档船型轮廓（`trainer-7m` `7.0m / 1350kg`、`racer-11m` `11.0m / 5800kg`、`cruiser-13m` `13.0m / 10800kg`），各自配备独立尺度、惯量、稳性曲线、Polar 极速表与 `visualScale`。
- **航线与碰撞（`course/`）**：`presets.ts`（`open-water-default` / `windward-leeward` / `triangle-regatta` / `nearshore-harbor`）、`geometry.ts`（起终点门穿越、绕标判定、边界距离与港口可见性）、`collision.ts`（2D 船体/障碍碰撞包络与安全出生点求解）。
- **实训引擎（`training/`）**：`missions.ts`（5 个内置实训任务：`tack-drill` / `gybe-trim` / `windward-leeward` / `heavy-weather` / `harbor-approach`）、`runtime.ts`（实时任务状态机与纯 SI `CoachingCue`）、`scoring.ts`（5 维度加权评分与违章扣分）。
- **航次分析（`analytics/`）**：`maneuvers.ts`（流式与批处理转向检测器，供 `analytics` 与 `training` 共享）、`polarMetrics.ts`（极速插值、Layline 切风线、航次 KPI 汇总）。
- **纯 SI 实况解说（`sailingStory.ts`）**：带边界滞回的航向段/效率/横倾状态分类器，仅输出强类型枚举码（`headlineCode` / `detailCode` / `actionHintCode`）与纯 SI `SailingNarrativeMetrics`，由 UI 层 `LiveStoryBanner.tsx` 按用户所选语言与速度单位格式化。

---

## 5. 船体层级、渲染管线、相机与音效（`src/scene/`）

### 5.1 分层船体与懒加载程序化回退

`src/scene/boat/ArticulatedRig.tsx` 严格按 `BOAT_NODE_NAMES`（`src/contracts/boat.ts`）装配可动节点（详见 [`docs/assets-spec.md`](./assets-spec.md)）：

- `SailboatRig.tsx` 默认加载 `GlbSailboatModel.tsx`（含 `CockpitHelmWheel.tsx` 驾驶舱 6 辐舵轮/磁罗经/绞盘），按 `VESSEL_VISUALS`（`vesselVisuals.ts`）为每种船型加载专属 `.glb` 与挂点，并应用 3Di 碳纤/涤纶动态帆 Shader；首屏只下载当前船型，其余在空闲时预取。
- `.glb` 加载失败或节点缺失时，由 `ErrorBoundary` 触发 `React.lazy(() => import("./ProceduralSailboatModel"))` 懒加载 `src/scene/boat/procedural/`，首屏零程序化放样开销。
- 多船对比/幽灵船由 `SceneRoot.tsx` 内的 `GhostFleetGate` 在存在对比轨时 `React.lazy` 加载 `GhostSailboat.tsx`，由 `multiVesselStepper.ts` 驱动最多 6 艘船体。

### 5.2 线性 HDR 管线、4 天气与 3 画质档位

- **单次 ToneMapping**：所有自定义 Shader（天空、海面、动态帆面、尾迹泡沫、近岸港）均输出线性 HDR 且复用 `src/scene/sky/atmosphere.ts` 的 `atmosphereUniforms` 与 `SKY_GLSL`（`skyRadiance` / `skyIrradiance` / `applyHaze`）；`<Canvas>` 固定 `NoToneMapping`，统一在 `<EffectComposer>` 末端执行唯一一次 `ToneMappingMode.ACES_FILMIC`。
- **4 天气预设（`WeatherPresetId`）**：`midday`（正午晴空）、`golden`（黄金时刻，加载 `ocean_golden.hdr` IBL）、`squall`（阵雨阴云，启用 `WeatherRain` 雨丝与半亮航行灯）、`dusk`（暮夜，启用星空、旋转灯塔光束与航行灯 `1.0`）；全部大气参数与全景云层以 `τ = 0.45s` 平滑过渡。
- **切换天气零重编译**：`SkyLight.tsx` 将四套环境光各预烘焙一次、之后只换贴图；点光源与雨幕常驻场景，仅调强度与实例数；`ShaderWarmup.tsx` 在船模就绪后一次性编译含隐藏物体在内的全部材质。
- **3 画质档位（`getGraphicsQualityProfile`）**，环境光统一为 `256`：
  - `low`：`dpr: 1`，关闭 `Bloom`，无 MSAA，以 `FXAA` 抗锯齿。
  - `medium`：`dpr: [1, 1.5]`，开启 `Bloom`（`luminanceThreshold = 1.15`），`composerMultisampling: 2`。
  - `high`：`dpr: [1, 2]`，开启 `Bloom`，`composerMultisampling: 4`。
- **自适应画质（`QualityGovernor.tsx` + `adaptiveQuality.ts`）**：桌面从原生 `high` 起步，移动端从 `medium` 起步。每秒统计一次平均帧时，连续 4 秒慢于 `34ms` 才沿 `QUALITY_LADDER` 下降一级（先降渲染比例，再降档位），连续 30 秒快于 `18.5ms` 才回升，且不再重试失败过的档位。用户手动选定画质后置 `graphicsQualityLocked`，不再自动改动；设置中的「自动」可解除锁定。自动降级的结果不会保存到下次会话。

### 5.3 5 档相机预设与防穿水底（`src/scene/camera/BoatCameraRig.tsx`）

| 预设 (`CameraPreset`) | 视角特征                                                                                                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chase`               | 右后侧低机位跟拍，平衡船壳水线与船尾 V 字尾迹                                                                                                                                    |
| `stern`               | 紧贴船尾的低视角，突出掌舵与帆形修整                                                                                                                                             |
| `cockpit`             | 上风舷舵手第一人称视角，机位随船型，换舷后自动换边；对 `camera.up` 施加 **35% 阻尼跟倾**（限幅 `±18°`），其余 4 档严格保持水平地平线                                             |
| `overview`            | 高空战术俯瞰，纵览航道、切风线与航迹                                                                                                                                             |
| `cinematic`           | 广电级自动导播（每 `9s` 循环切换 `bow-quarter` / `stern-chase` / `drone-overview` / `cockpit-trim` 4 机位并缓慢环绕；任意用户拖拽/滚轮立即 `yieldCinematicDirector` 交出控制权） |

全视角在 `useFrame` 内复用单实例 `WaveFieldSampler.sampleInto` 执行 `clampCameraAboveWave`（外景最小净空 `0.65m`，驾驶舱 `0.45m`），杜绝大浪穿入水下。

### 5.4 纯 WebAudio 5 层海洋环境音 + 5 类交互音效（`src/scene/audio/`）

无外部音频文件，全部由 WebAudio 实时合成（`noiseDsp.ts` + `audioGraph.ts` + `sfxSynthesizer.ts`），默认静音并在用户点击开启后懒建 `AudioContext`，`useFrame` 零分配只读遥测并经 `setTargetAtTime` 平滑更新：

- **5 层环境音（`ambientMix.ts`）**：① 表观风啸（带通粉噪） ② 海浪涌声（低通布朗噪，随有效浪高调制） ③ 船首破浪水声（高通水花噪，响应 `sogMps` 与船头扎浪） ④ 顶风失风帆布扑动（LFO 调制共振噪） ⑤ 阵雨雨幕（`weatherPreset === "squall"` 激活）。
- **5 类交互音效（`sfxTriggers.ts`）**：① 训练起航双频气笛（`airhorn`） ② 手动调帆金属绞盘棘轮声（`winchClick`） ③ 换舷/顺风换舷帆布甩响（`sailSnap`，滞回过零防误触） ④ 绕标/任务完成双音提示铃（`markChime`，18m 武装 → 13m 触发防出生误响） ⑤ 浮标/码头/防波堤/边界碰撞闷响（`collisionThud`）。

---

## 6. UI 堆叠层级、弹窗底座与懒加载分包（`src/ui/`）

- **唯一堆叠层级常量（`src/ui/layers.ts` `Z_LAYER`）**：
  `STAGE ("z-10")` < `BOTTOM_DOCK ("z-20")` < `FLOATING_ALERT ("z-25")` < `HEADER ("z-30")` < `HEADER_MENU ("z-40")` < `PORTAL_POPOVER ("z-50")` / `MODAL ("z-50")`；致命场景降级层（`SceneUnavailable` / `WebGLContextRecoveryOverlay`）在根上下文占 `z-40` 覆于 `HudRoot`。
- **启动封面（`index.html` `#boot-cover`）**：在脚本加载前即显示品牌封面，由 `useBootCover` 在场景首帧呈现后淡出；慢网下最多停留 `8s`，之后由加载胶囊接手。
- **统一弹窗底座（`src/ui/components/ModalDialog.tsx`）**：全部工作台模态框共享原生 Top-Layer `<dialog>` 壳，集成 `useSafeDialogBackdrop`（防滑杆拖出误关）、`.glass-surface-3`、`Z_LAYER.MODAL`、统一焦点环（`FOCUS_RING`）与视口高度限制。
- **按需懒加载分包（`LazySlot` + `LazyChunkBoundary`）**：
  - `src/ui/HudRoot.tsx` 通过 `React.lazy` 拆出 12 个重型 UI 面板与弹窗：`TacticalChart2D`（含瓦片卸载保护）、`VoyageChartsDrawer`、`SimControlPanel`、`VoyageLibraryDrawer`、`ImportModal`、`LiveConnectModal`、`CourseEditorModal`、`ScorecardModal`、`SettingsModal`、`ShortcutHelpModal`、`TrainingMissionPanel`（选关大厅 + 实时任务 HUD）。
  - 加载异常由 `LazyChunkBoundary` 呈现可重试提示条，不静默吞错。
  - 结合 `scene` 侧 `PhysicsWorld`（Rapier WASM）、`GhostSailboat` 与 `ProceduralSailboatModel` 懒加载，首屏入口包压缩至 `index-*.js` ~`320 kB`（`~98 kB` gzip）。
