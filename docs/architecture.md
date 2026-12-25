# vela-sim 架构：双模数据流与锁定约定

本文锁定三件事：双模切换语义、高低频状态桥、**零歧义的坐标/符号/单位约定**。

**SSOT 归属**：`src/contracts/` 是运行期与类型层的唯一 SSOT（类型 / 常量 / 单位）；`docs/architecture.md` 与 `docs/data-contract.md` 是与之**保持 1:1 同步的架构与契约规格说明**。两侧出现分歧即为缺陷：先改 `src/contracts/`，同一轮内同步本文与数据契约，不许任何一侧单独漂移。

## 1. 双模切换与数据流

```mermaid
flowchart TD
  subgraph MA["Mode A: simulation（Rapier 驱动）"]
    A1["src/store/useAppStore<br/>wind / seaState / windWaveCoupled<br/>controls / autopilot / audioEnabled"]
    A2["src/domain 纯 TS<br/>8 分量 Gerstner 波场 + 2D Newton 求逆 + 轨道速度<br/>多点浮力/波面法向推力 + 相对水流龙骨/舵<br/>+ 帆升力/阻力 + 自动舵 PD"]
    A3["src/scene/PhysicsRig<br/>Rapier RigidBody 6DOF<br/>addForce(N) / addTorque(N·m)"]
    A1 --> A2
    A2 -->|"ForceTorqueResult"| A3
    A3 -->|"每帧就地采样 CanonicalTelemetryFrame"| A4["telemetryChannel.liveFrame + RingBuffer"]
    A3 -.->|"isRecording = true"| A5["recorder buffer → TelemetryDataset"]
  end
  subgraph MB["Mode B: replay（Physics paused）"]
    B1["TelemetryDataset.frames"]
    B2["playbackDriver<br/>按 playback.timeSec 线性插值<br/>（headingRad 走最短弧）"]
    B3["telemetryChannel.liveFrame"]
    B4["BoatRoot / 分层 transform 直驱<br/>&lt;Physics paused={true}&gt;"]
    B1 --> B2 -->|"写入"| B3 --> B4
  end
  A4 --> TH["useThrottledTelemetry 10–15Hz"]
  B3 --> TH
  A4 & B3 -.->|"60fps 只读零重渲染"| SC["BoatCameraRig / OceanAudio<br/>OceanSurface / WakeAndSpray"]
  TH --> UI["src/ui：HUD / 轨迹线 / 实时曲线"]
  A5 -.->|"simulation → replay：载入最新录制"| B1
  B4 -.->|"replay → simulation：handoffPose + wind 交接"| A3
```

- **Mode A `simulation`**：`domain` 纯函数算出**世界系**合力与合力矩（`ForceTorqueResult`，见 §3.6），`scene` 原样喂给 Rapier 六自由度刚体的 `addForce` / `addTorque`（单位已是 `N` / `N·m`，零坐标系换算、零冲量换算）；物理步进后就地采样一帧 `CanonicalTelemetryFrame` 写入 `TelemetryChannel`，`isRecording` 时追加到录制缓冲。
- **Mode B `replay`**：`<Physics paused={true}>` 冻结物理步进，保证时间轴拖拽与 `0.5x / 1x / 2x / 4x` 变速**零抖动**；回放驱动在 `TelemetryDataset.frames` 上插值，写入同一个 `TelemetryChannel`，再直驱分层船体 transform。两模共用同一条遥测通道，HUD 代码零分支。

### 模式切换语义

| 迁移 | 语义（以 `useAppStore.setMode` 实现为准） |
|---|---|
| `simulation → replay` | 载入 `recordedDataset ?? builtinDataset`（无录制则回落到内置 60s 确定性航迹）并同步 `activeDatasetMeta = dataset.meta`；`playback` 重置为 `{ ...DEFAULT_PLAYBACK_STATE, durationSec: dataset.meta.durationSec }`（`timeSec = 0`、`isPlaying = false`、`speed = 1`，时长取自新数据集），`isRecording` 置 `false`，`handoffPose` 清空，`autopilot` 复位为 `DEFAULT_AUTOPILOT_STATE` |
| `replay → simulation` | **必定暂停回放**（`playback.isPlaying = false`，`timeSec` / `speed` 原样保留，不回零），同时自当前 `telemetryChannel.getLiveFrame()` 交接 `handoffPose`（`x, y, z, headingRad, pitchRad, rollRad, vx, vy, vz`）与 `wind`（`trueWindSpeedMps, trueWindDirRad`），物理从该状态续算；`telemetryChannel.size === 0`（尚无任何帧）时只切 `mode` 并暂停，**不伪造位姿**（`handoffPose = null`） |
| Reset Origin | 唯一显式回原点动作（独立按钮 → `requestSimReset()`：`simResetVersion + 1`、清空 `handoffPose` 并复位 `autopilot = DEFAULT_AUTOPILOT_STATE`），不隐含在任何模式切换里 |

> 重复 `setMode('simulation')`（已在 `simulation`）仍会把残留的 `isPlaying = true` 压回 `false`，其余情况为幂等空操作，不触发数据集重载或位姿交接。

## 2. 高低频状态桥（`src/store/`）

| 通道 | 文件 | 内容 | 频率 |
|---|---|---|---|
| 低频 UI / 控制 | `useAppStore.ts`（Zustand，零 `@/domain` 依赖） | `mode`、`playback`、`wind`、`seaState`、`windWaveCoupled`（默认 `true`）、`controls`、`autopilot`（`AutopilotState`，默认 `off`）、`cameraPreset`（`"chase" \| "stern" \| "cockpit" \| "overview"`）、`layers`、`audioEnabled`（默认 `false`）、`activeDatasetMeta`、`isRecording` | 用户事件驱动 |
| 高频遥测 | `telemetryChannel.ts`（纯 TS，零 React） | 可变 `liveFrame`（就地改写，零分配）+ 定容 `RingBuffer`（轨迹线与近期图表历史）；供 `BoatCameraRig`、`OceanAudio`、`OceanSurface`、`WakeAndSpray` 60fps 只读消费 | 60fps |
| 采样桥 | `useThrottledTelemetry.ts` | 轮询 `liveFrame` 快照供 HUD 渲染 | 10–15Hz |

红线：`useFrame` 内只许写 `telemetryChannel`，绝不碰 React / Zustand setter。`useAppStore` 仅存纯数据结构与 setter，不 import `domain`：风浪联动推导（`deriveSeaStateFromWind`）在 UI 事件处执行，自动舵 PD 伺服（`computeAutopilotRudder`）在 `PhysicsRig` 物理步前执行并经 `telemetryChannel` 发布实际舵角。

## 3. 锁定坐标系、欧拉序、符号约定与单位

### 3.1 世界系（Three.js 与 Rapier 原生右手 Y-Up）

- `+X = 东(East)`，`+Y = 上(Up)`（平均海平面 `y = 0`），`-Z = 北(North)`。
- 右手校验：`(+X) × (+Y) = (+Z)`，即 `East × Up = South`。

### 3.2 船体局部系（中立位姿 `heading=0, pitch=0, roll=0`，船头朝北）

| 部位 | 局部轴 |
|---|---|
| 船头 Bow | `-Z_local` |
| 船尾 Stern | `+Z_local` |
| 右舷 Starboard | `+X_local` |
| 左舷 Port | `-X_local` |
| 桅顶 Mast Up | `+Y_local` |

### 3.3 单位

`contracts` / `domain` / `store` / `scene` 内部**纯 SI**：米 `m`、`m/s`、弧度 `rad`、秒 `s`，力 `N`、力矩 `N·m`、角速度 `rad/s`。节（精确定义 `1 kn = 1852 / 3600 m/s ≈ 0.5144444444444445 m/s`，即 `KNOTS_TO_MPS`；**禁止写成截断的 `0.514444`**）、度（`DEG_TO_RAD = π/180`）、WGS84 `(latDeg, lonDeg)` **只允许**出现在 `adapters` 出入口与 `ui` 显示格式化。

### 3.4 欧拉序：内旋 `YXZ`

```
R = R_y(-headingRad) · R_x(+pitchRad) · R_z(-rollRad)
```

对应 Three.js：`new THREE.Euler(+pitchRad, -headingRad, -rollRad, 'YXZ')`。

**`EulerYXZ` 类型锁定（`src/contracts/coordinates.ts`，逐字同步）**：

```ts
/** Three.js Euler components in radians, applied in intrinsic YXZ order. */
export interface EulerYXZ {
  readonly x: number; // = +pitchRad
  readonly y: number; // = -headingRad
  readonly z: number; // = -rollRad
  readonly order: 'YXZ';
}
```

**符号陷阱（故意用 `x / y / z` 而非 `pitch / heading / roll` 命名的原因）**：这三个分量是**已经取好符号的 Three.js 旋转分量**，不是遥测角本身 —— `z ≠ rollRad` 而是 `-rollRad`，`y = -headingRad`。字段名与 `THREE.Euler` 完全同构，因此装配是**零转换直喂**，中间不得再补负号、不得重排顺序：

```ts
new THREE.Euler(euler.x, euler.y, euler.z, euler.order)
// ≡ new THREE.Euler(+pitchRad, -headingRad, -rollRad, 'YXZ')
```

`order` 为字面量类型 `'YXZ'`，欧拉序被类型系统钉死，不可能传入 `'XYZ'` 等其它序。

`AttitudeConverter.toThreeEulerYXZ / fromThreeEulerYXZ`（`src/domain/coordinates.ts`）是该映射的唯一实现入口，必须互为严格逆变换（Vitest 往返断言）。

| 角 | 取值域 | 符号含义 | Three.js 映射 |
|---|---|---|---|
| `headingRad` | `[0, 2π)` | 罗经角，自北顺时针（`0 = 北 -Z`，`π/2 = 东 +X`） | `rotation.y = -headingRad` |
| `pitchRad` | `[-π/2, +π/2]` | 船头上仰 = `+`，船头下扎 = `-` | `rotation.x = +pitchRad` |
| `rollRad` | `[-π/2, +π/2]` | 右舷横倾（右舷下沉、桅杆倒向 `+X`）= `+`，左舷横倾 = `-` | `rotation.z = -rollRad` |

由 `headingRad` 导出的世界水平向量（实现与测试都用这两式）：

```
forward_h   = ( sin(headingRad), 0, -cos(headingRad) )   // 船头指向
starboard_h = ( cos(headingRad), 0,  sin(headingRad) )   // 右舷指向
```

### 3.5 风、帆、舵物理一致性表

| 量 | 取值域 | 锁定语义 |
|---|---|---|
| `trueWindDirRad` | `[0, 2π)` | 气象惯例 **COMING FROM** 罗经方位（`0` = 北风，从 `-Z` 吹向 `+Z`）。世界 XZ 空气速度向量：`v_wind = (-V_tw · sin(trueWindDirRad), 0, +V_tw · cos(trueWindDirRad))` |
| `apparentWindAngleRad` (AWA) | `[-π, +π]` | 相对船头的**来风**角：`0` = 正顶风，`+` = 右舷来风 / 右舷抢风（Starboard tack），`-` = 左舷来风 / 左舷抢风（Port tack） |
| `mainSailAngleRad`、`jibSailAngleRad` | `[-π/2, +π/2]` | 帆桁/帆脚相对船尾中线 `+Z_local` 的偏转：`+` = 摆向右舷 `+X`，`-` = 摆向左舷 `-X`；Three.js `boomPivot.rotation.y = +mainSailAngleRad` |
| `rudderAngleRad` | `[-0.6109, +0.6109]`（`±35°`，即 `MAX_RUDDER_RAD`） | `+` = 右转（`headingRad` 增大）。后缘摆向右舷（`rudderPivot.rotation.y = +rudderAngleRad`）→ 水流把船尾推向左舷 → 船头转向右舷 |
| `SeaStateParams.waveDirRad` | `[0, 2π)` | 气象惯例 **COMING FROM** 罗经方位，**与 `trueWindDirRad` 完全同构**：`0` = 浪自北（`-Z`）来、向南（`+Z`）传播。波面传播方向向量 `(-sin(waveDirRad), 0, +cos(waveDirRad))`，与 `v_wind` 同式。**禁止**把它读成「浪涌去向」 |

**物理定律（Vitest 必须断言的不变量）**：右舷来风（`AWA > 0`）把帆桁吹向左舷（`mainSailAngleRad < 0`），**并且**把船压向左舷横倾（`rollRad < 0`）。三者符号必须同时成立，缺一即为缺陷。

### 3.6 力 / 力矩 / 角速度接口锁定（`domain` ↔ Rapier 零换算）

```ts
// src/contracts/simulation.ts
export interface ForceTorqueResult {
  /** World-frame force in N for Rapier addForce. */
  readonly forceWorld: Vec3;
  /** World-frame torque in N·m for Rapier addTorque. */
  readonly torqueWorld: Vec3;
}

// src/domain/hydrodynamics.ts
export interface HullState extends SailboatPoseSnapshot {
  readonly timestampSec: number;
  /** World-frame angular velocity in rad/s. */
  readonly angularVelocityWorld: Vec3;
}
```

- `forceWorld` / `torqueWorld` **两者都在世界系**（`+X` 东 / `+Y` 上 / `-Z` 北），单位已是 SI 的 `N` 与 `N·m`：直接对应 Rapier 的 `rigidBody.addForce(forceWorld, true)` / `addTorque(torqueWorld, true)`，**既不做船体系→世界系换算，也不做力→冲量换算**（冲量口径需 `N·s`，与本契约不符，禁止改用 `applyImpulse`）。`domain` 内若在船体系算出分量，必须在返回前转回世界系。
- 字段名后缀 `World` 即坐标系断言；不存在 `forceLocal` / `torqueLocal` / `forceN` / `torqueNm` 等别名，需要船体系中间量时只作为 `domain` 内部局部变量，不得泄漏进契约。
- `HullState.angularVelocityWorld` 同为**世界系 `rad/s`**，与 Rapier `rigidBody.angvel()` 同系同单位，直取直喂。
- `HullState` 继承 `SailboatPoseSnapshot`（`x, y, z, headingRad, pitchRad, rollRad, vx, vy, vz`，全为 `CanonicalTelemetryFrame` 的同名子集），因此位姿语义与 §3.4 / §3.5 表格完全一致，不另立约定。

### 3.7 8 分量 Gerstner 波场、水动力耦合、海况默认与自动舵

- **默认海况与预设（`src/contracts/simulation.ts`）**：
  - `DEFAULT_SEA_STATE = { waveHeightM: 1.25, wavePeriodSec: 5.8, waveDirRad: Math.PI / 4 }`（黄金时刻中浪基准）；`DEFAULT_WIND_PARAMS = { trueWindSpeedMps: 6, trueWindDirRad: Math.PI / 4 }` 保持不变，确保 `docs/data-contract.md` 缺风降级语义兼容。
  - `SEA_STATE_PRESETS` 定义 4 档海况预设：`calm`（`3.5 m/s / 0.45 m / 4.5 s`）、`moderate`（`7.5 m/s / 1.35 m / 5.8 s`）、`fresh`（`12.5 m/s / 2.30 m / 6.8 s`）、`storm`（`18.5 m/s / 3.30 m / 7.6 s`）。
  - 风浪联动开启（`windWaveCoupled = true`）时，`deriveSeaStateFromWind(wind)`（`src/domain/waves.ts`）按单调平滑曲线映射出 `waveHeightM ∈ [0.15, 3.5]`、`wavePeriodSec ∈ [3.8, 8.2]` 与 `waveDirRad = normalizeAngle2Pi(wind.trueWindDirRad)`；关闭后允许独立调节浪高、浪周期与浪来向（支持风浪异向）。
- **8 分量 Gerstner 波场与同源求逆（`src/domain/waves.ts` ↔ `src/scene/ocean/waveUniforms.ts`）**：
  - `WAVE_SPECTRUM_WEIGHTS` 包含 8 个深水频散分量（`wavelengthRatio` 跨度 `1.0 → 0.08`，方向展宽 `[-0.72, +0.72] rad`，权重和严格为 `1.0`），每分量水平振幅 `horizAmpM` 施加全局陡度上限 `MAX_WAVE_STEEPNESS = 0.62`（$\sum k_i B_i \le 0.62$），在任意极端海况下保证二维雅可比 $\det J > 0$（无波面自交与 NaN）。
  - 正向 Gerstner 参数化（给定未偏移平面点 $\mathbf{p}_0$）：$\theta_i = k_i(\mathbf{d}_i \cdot \mathbf{p}_0) - \omega_i t + \phi_{0,i}$，$\Delta\mathbf{p}_{\text{xz}} = +\sum B_i \mathbf{d}_i \cos\theta_i$，$y = \sum A_i \sin\theta_i$。
  - CPU `createWaveFieldSampler().sampleInto` 通过 3 步二维 Newton 迭代求逆，在零分配下返回世界高程 `elevationM`、精确世界坡度 `(slopeX, slopeZ)`、三维水粒子轨道速度 `orbitalVelocity`（波峰顺向、波谷逆向、迎波面上升）与雅可比压缩度 `crestFactor = clamp(1 - det J, 0, 1)`；GPU 端以 8 分量 uniform + 同源 `WAVE_GLSL` 渲染多级加密海面与白帽/SSS/水线泡沫，并对航迹线与尾迹做波面求逆贴合。
- **波浪-水动力耦合（`buoyancy.ts` / `keel.ts` / `rudder.ts`）**：
  - `buoyancy.ts` 保持 8 个水线浮力站采样：垂向阻尼使用相对波面垂速 `verticalSpeed - wave.orbitalVelocity.y`；沿波面法向施加受吃水深度指数衰减的 Froude-Krylov 水平坡度分量（顺浪下滑加速 / 迎浪爬坡阻滞）；按浸水权重累计深度衰减后的水平轨道速度写入 `HullLoads.waterVelocity`。
  - `keel.ts` 与 `rudder.ts` 均以相对水流速度 `velocity - waterVelocity` 计算水动力（平静海 `waterVelocity = 0` 时与静水公式等价）。
- **自动舵与 VMG（`src/domain/autopilot.ts`、`src/domain/wind.ts`）**：
  - `AutopilotState = { mode: "off" | "heading" | "awa", targetRad }`：`heading` 目标归入 `[0, 2π)`，`awa` 目标限幅于 `[-π, π]`；`computeAutopilotRudder` 使用 PD 控制（`yawRate = -angularVelocityWorld.y`，输出限幅 `±MAX_RUDDER_RAD`）。
  - `PhysicsRig` 在物理步前执行自动舵伺服（仅平滑更新实舵角并经 `telemetryChannel` 发布，绝不在 `useFrame` 内写 Zustand）；任何手动舵操作（键盘 `A / D / ArrowLeft / ArrowRight / Space`、UI 舵角滑杆或回中按钮）均立即将 `autopilot.mode` 切回 `"off"`。
  - `computeVmgMps(frame)` 计算船体水平速度在真风来向轴上的投影（正值 = 迎风推进，负值 = 顺风推进），供 HUD 实时显示 VMG。

## 4. 分层船体层级与 `.glb` 替换接口

```
BoatRoot                      position = (x, y, z)，rotation = Euler(+pitch, -heading, -roll, 'YXZ')
├─ HullMesh                   船体
├─ DeckAndFittings            甲板与索具配件
├─ KeelMesh                   龙骨（横向阻力作用体）
├─ RudderPivot                rotation.y = +rudderAngleRad
│  └─ RudderBladeMesh
└─ MastGroup                  桅杆
   ├─ BoomPivot               rotation.y = +mainSailAngleRad
   │  └─ MainSailMesh
   └─ ForestayPivot           rotation.y = +jibSailAngleRad
      └─ JibSailMesh
```

**替换接口约定**：每个层级节点使用上表中的固定命名，并在挂载点（`RudderPivot`、`BoomPivot`、`ForestayPivot`、桅脚、帆脚索点）定义具名 anchor。Slice 1 的程序化网格与后续外部 `.glb` 节点通过**同名节点 + 同 anchor** 对接，因此换模型时**不改动物理参数、不改动遥测绑定、不改动 transform 写入代码**；物理与遥测只认节点名与局部轴，不认网格几何。

**现行实现（Slice 3）**：`src/scene/boat/ArticulatedRig.tsx` 是上述层级的唯一装配点，程序化船模与 `public/models/sailboat.glb` 只负责往 `hull / rudder / spars / boom` 插槽里填网格；动态主帆与前帆始终由 `sailShader.ts` 生成。`.glb` 的枢轴位置直接读自同名节点，帆边尺寸在 `sailGeometry.ts` 按实测桅杆/横桁/前支索给出，`BOAT_RIG_DIMENSIONS` 仍只描述物理与程序化船模。`.glb` 加载中、缺失或节点改名时自动回退程序化船模。

## 5. 线性 HDR 色彩管线

场景内所有自定义 Shader（含多级加密海面的白帽泡沫、逆光次表面透绿 SSS 与船舷水线泡沫）输出**线性 HDR**（海面亮度严格控制在 Bloom 阈值以下防过曝）且不得 `#include <tonemapping_fragment>`；`<Canvas>` 固定 `NoToneMapping`，色调映射只在 `<EffectComposer>` 末端（Bloom 之后）以 `ACES_FILMIC` 做一次。天空、海面、帆面与泡沫共用 `src/scene/sky/atmosphere.ts` 的 `skyRadiance` / `applyHaze`，保证地平线无接缝。

## 6. 视角预设、防穿水底与程序化海洋音效

- **4 档相机预设（`CameraPreset = "chase" | "stern" | "cockpit" | "overview"`）与波面净空钳位**：
  - `BoatCameraRig` 新增 `"cockpit"` 驾驶舱舵手位视角（位于船尾右舷望向甲板、主前帆与迎面波浪），对 `camera.up` 施加 **35% 阻尼跟倾**（限幅 `±18°` 防晕船）；`chase` / `stern` / `overview` 保持严格地平线水平（`up = (0, 1, 0)`）。
  - 全视角在 `BoatCameraRig` 内复用单实例 `createWaveFieldSampler().sampleInto` 采样相机所在 `(x, z)` 的实时 Gerstner 波高，经纯函数 `clampCameraAboveWave` 强制相机高度维持在波面安全净空之上，杜绝大浪或低视角环绕穿入水下。
- **Web Audio 程序化环境音（`src/scene/audio/OceanAudio.tsx` + `audioMix.ts`）**：
  - 无渲染子树组件挂于 `<Canvas>` 内，默认静音（`audioEnabled = false`）；仅在用户点击顶栏声音按钮后延迟创建/恢复 `AudioContext`，组件卸载时释放全部音频节点。
  - 严格遵守 `useFrame` 零重渲染红线：每帧只读 `telemetryChannel.getLiveFrame()` 与 `useAppStore.getState()`，经纯函数 `computeOceanAudioMix` 计算 4 路有界增益与滤波频率（风啸、海浪涌声、船首破浪水声、顶风失风帆布扑动），通过 `AudioParam.setTargetAtTime` 平滑更新；静音或回放暂停时全部增益平滑归零，绝不在 `useFrame` 内触发 React/Zustand 更新或分配对象。
