# vela-sim 架构：双模数据流与锁定约定

本文锁定三件事：双模切换语义、高低频状态桥、**零歧义的坐标/符号/单位约定**。

**SSOT 归属**：`src/contracts/` 是运行期与类型层的唯一 SSOT（类型 / 常量 / 单位）；`docs/architecture.md` 与 `docs/data-contract.md` 是与之**保持 1:1 同步的架构与契约规格说明**。两侧出现分歧即为缺陷：先改 `src/contracts/`，同一轮内同步本文与数据契约，不许任何一侧单独漂移。

## 1. 双模切换与数据流

```mermaid
flowchart TD
  subgraph MA["Mode A: simulation（Rapier 驱动）"]
    A1["src/store/useAppStore<br/>wind / seaState / controls"]
    A2["src/domain 纯 TS<br/>波面高程 waveElevation(x,z,t)<br/>多点浮力 + 龙骨横向阻力<br/>+ 帆升力/阻力 + 舵力矩"]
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
  TH --> UI["src/ui：HUD / 轨迹线 / 实时曲线"]
  A5 -.->|"simulation → replay：载入最新录制"| B1
  B4 -.->|"replay → simulation：handoffPose + wind 交接"| A3
```

- **Mode A `simulation`**：`domain` 纯函数算出**世界系**合力与合力矩（`ForceTorqueResult`，见 §3.6），`scene` 原样喂给 Rapier 六自由度刚体的 `addForce` / `addTorque`（单位已是 `N` / `N·m`，零坐标系换算、零冲量换算）；物理步进后就地采样一帧 `CanonicalTelemetryFrame` 写入 `TelemetryChannel`，`isRecording` 时追加到录制缓冲。
- **Mode B `replay`**：`<Physics paused={true}>` 冻结物理步进，保证时间轴拖拽与 `0.5x / 1x / 2x / 4x` 变速**零抖动**；回放驱动在 `TelemetryDataset.frames` 上插值，写入同一个 `TelemetryChannel`，再直驱分层船体 transform。两模共用同一条遥测通道，HUD 代码零分支。

### 模式切换语义

| 迁移 | 语义（以 `useAppStore.setMode` 实现为准） |
|---|---|
| `simulation → replay` | 载入 `recordedDataset ?? builtinDataset`（无录制则回落到内置 60s 确定性航迹）并同步 `activeDatasetMeta = dataset.meta`；`playback` 重置为 `{ ...DEFAULT_PLAYBACK_STATE, durationSec: dataset.meta.durationSec }`（`timeSec = 0`、`isPlaying = false`、`speed = 1`，时长取自新数据集），`isRecording` 置 `false`，`handoffPose` 清空 |
| `replay → simulation` | **必定暂停回放**（`playback.isPlaying = false`，`timeSec` / `speed` 原样保留，不回零），同时自当前 `telemetryChannel.getLiveFrame()` 交接 `handoffPose`（`x, y, z, headingRad, pitchRad, rollRad, vx, vy, vz`）与 `wind`（`trueWindSpeedMps, trueWindDirRad`），物理从该状态续算；`telemetryChannel.size === 0`（尚无任何帧）时只切 `mode` 并暂停，**不伪造位姿**（`handoffPose = null`） |
| Reset Origin | 唯一显式回原点动作（独立按钮 → `requestSimReset()`：`simResetVersion + 1` 且清空 `handoffPose`），不隐含在任何模式切换里 |

> 重复 `setMode('simulation')`（已在 `simulation`）仍会把残留的 `isPlaying = true` 压回 `false`，其余情况为幂等空操作，不触发数据集重载或位姿交接。

## 2. 高低频状态桥（`src/store/`）

| 通道 | 文件 | 内容 | 频率 |
|---|---|---|---|
| 低频 UI / 控制 | `useAppStore.ts`（Zustand） | `mode`、`playback`、`wind`、`seaState`、`controls`、`cameraPreset`、`layers`、`activeDatasetMeta`、`isRecording` | 用户事件驱动 |
| 高频遥测 | `telemetryChannel.ts`（纯 TS，零 React） | 可变 `liveFrame`（就地改写，零分配）+ 定容 `RingBuffer`（轨迹线与近期图表历史） | 60fps |
| 采样桥 | `useThrottledTelemetry.ts` | 轮询 `liveFrame` 快照供 HUD 渲染 | 10–15Hz |

红线：`useFrame` 内只许写 `telemetryChannel`，绝不碰 React / Zustand setter。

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

场景内所有自定义 Shader 输出**线性 HDR** 且不得 `#include <tonemapping_fragment>`；`<Canvas>` 固定 `NoToneMapping`，色调映射只在 `<EffectComposer>` 末端（Bloom 之后）以 `ACES_FILMIC` 做一次。天空、海面、帆面与泡沫共用 `src/scene/sky/atmosphere.ts` 的 `skyRadiance` / `applyHaze`，保证地平线无接缝。
