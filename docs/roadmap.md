# vela-sim 路线图：4 个可交付切片

策略：**视觉与回放先行**。Slice 1 先把「看得见、能拖时间轴」的闭环立起来，Slice 2 再把纯 TS 物理与 Rapier 接上去，Slice 3 做视觉精雕，Slice 4 做协议解耦与全链路终验。每个切片都必须自身可编译、可演示、门禁真绿。

每切片四段式：改动范围 / Non-Goals / 自动化验收 / 肉眼验收。

---

## Slice 1：海面船模与传感器复现闭环

### 1. 本步改动范围

- `src/contracts/`：`CanonicalTelemetryFrame`、`TelemetryDatasetMeta` / `TelemetryDataset`、`FieldSource` / `FieldProvenance`、模式与播放枚举、SI 常量（SSOT 落地）。
- `src/store/`：`useAppStore.ts`（`mode` / `playback` / `cameraPreset` / `layers` / `activeDatasetMeta`）、`telemetryChannel.ts`（可变 `liveFrame` + 定容 `RingBuffer`）、`useThrottledTelemetry.ts`（10–15Hz）。
- `src/adapters/`：内置 60s 确定性航迹生成器（**迎风抢风 tack → 横风满帆加速 beam reach → 绕标 mark rounding**，固定种子、逐帧产出 Canonical 帧）；回放插值驱动。
- `src/scene/`：Fresnel 海面（含地平线雾）、分层程序化帆船（`BoatRoot / HullMesh / DeckAndFittings / KeelMesh / RudderPivot / MastGroup / BoomPivot / ForestayPivot`，预留 `.glb` 同名挂点）、阻尼平滑且锁定地平线的多预设相机、3D 轨迹线。
- `src/ui/`：深色玻璃拟态核心 HUD（航速 / 航向 / 横倾 / 俯仰 / 风况 / 时间）、时间轴（play / pause / scrub / `0.5x–4x`）、图层开关。
- `src/App.tsx`：薄组合根装配。

### 2. 明确不做什么（Non-Goals）

不接 Rapier 物理、不做任何力学求解（Slice 2）；不写帆面 Shader、不做水花尾迹与粒子（Slice 3）；不做文件上传与表头映射 UI（Slice 4）；不做 `.glb` 实际加载（只留接口）；不做移动端适配。

### 3. 自动化验收标准

- `pnpm check` + `pnpm build` 全绿。
- Vitest：内置航迹生成器在同种子下**逐帧字节级确定性**（两次生成深度相等）。
- Vitest：全部 60s 帧的 20 个字段均 `Number.isFinite`，无 `undefined` / `NaN`；`timestampSec` 严格单调非减；`headingRad ∈ [0, 2π)`、`pitchRad/rollRad ∈ [-π/2, π/2]`、`rudderAngleRad ∈ [-0.6109, 0.6109]`。
- Vitest：回放插值在 `t = frames[i].timestampSec` 处精确还原第 `i` 帧；`headingRad` 跨 `0/2π` 走最短弧（如 `350° → 10°` 插值不得反向扫过 `340°`）。
- Vitest：`RingBuffer` 定容环绕正确，超容量写入不增长底层数组。
- oxlint 层级矩阵零违规（`src/scene` 不含 adapters / ui import，`src/ui` 不含 three / scene import）。

### 4. 肉眼视觉与交互验收标准

- 海面有 Fresnel 掠射反光与地平线雾融合，无突兀硬边；船停在水面上而非浮空或穿模。
- 船体分层可见：舵、帆桁、前帆随遥测帧联动，符号与 `docs/architecture.md` §3.5 一致（右舷来风 → 帆桁偏左舷 → 船向左舷倾）。
- 时间轴拖拽跟手、无跳帧；`0.5x / 1x / 2x / 4x` 切换平滑；暂停后画面完全静止。
- 相机预设切换有阻尼过渡、地平线始终水平不翻滚。
- HUD 读数以 10–15Hz 更新（不是 60fps 抖动、也不是肉眼可见的卡顿）；React DevTools Profiler 中 `useFrame` 期间**零组件重渲染**。
- 3D 轨迹线随船延伸，绕标处弧线连续。

---

## Slice 2：Rapier 物理仿真与录制回放闭环

### 1. 本步改动范围

- `src/domain/`（纯 TS，零框架）：`waveField.ts`（波面高程与坡度）、`buoyancy.ts`（多点浮力采样）、`keel.ts`（龙骨横向阻力）、`sail.ts`（帆升力 / 阻力）、`rudder.ts`（舵力矩），统一输出 `ForceTorqueResult`。
- `src/scene/`：Rapier 六自由度刚体集成，每帧把世界系 `ForceTorqueResult`（`forceWorld` / `torqueWorld`）原样喂给 `addForce` / `addTorque`（见 architecture §3.6，零坐标系换算、零冲量换算）；物理步进后就地采样 Canonical 帧写入 `TelemetryChannel`；`replay` 模式下 `<Physics paused={true}>`。
- `src/store/`：`wind` / `seaState` / `controls` / `isRecording` 接入。
- `src/ui/`：风速风向、浪高、舵角滑杆 + 键盘掌舵 + 自动收放帆开关；一键录制 → 回放 / 导出 JSON。
- `src/adapters/`：录制缓冲 → `TelemetryDataset` 序列化与 JSON 导出。

### 2. 明确不做什么（Non-Goals）

不做帆面 Shader 与粒子特效（Slice 3）；不做外部文件导入与映射（Slice 4）；不做多船、不做碰撞与赛道判罚；不改 Slice 1 已锁定的坐标与符号约定。

### 3. 自动化验收标准

- `pnpm check` + `pnpm build` 全绿；`src/domain/**` 覆盖率为 100% 的物理不变量测试。
- Vitest 物理不变量（全部为硬断言，禁止弱化）：
  - **风-帆-横倾符号**：`AWA > 0` ⟹ `mainSailAngleRad < 0` 且稳态 `rollRad < 0`（左舷来风镜像成立）。
  - **不得顶风倒退**：`|AWA| < no-go` 时沿 `forward_h` 的速度分量不得为显著正向推进（不产生顶风前进动力）。
  - **远离原点稳定性**：在 `(x, z) = (1e5, 1e5)` 处步进 `60s`，姿态与速度保持有限且有界，无数值爆炸。
  - **恶劣海况不翻船**：高风速 + 大浪参数下 `|rollRad|` 始终 `< π/2`，不出现翻转或龙骨朝天。
  - 浮力：静水中稳态吃水收敛，合力竖直分量趋近重力；舵力矩：`rudderAngleRad > 0` ⟹ `d(headingRad)/dt > 0`。
- Vitest：录制 → 导出 JSON → 重新载入，帧数据往返无损（逐字段严格相等）。

### 4. 肉眼视觉与交互验收标准

- 船随浪起伏、迎浪时船头上仰，加风后明显横倾并加速，收帆后横倾回落。
- 键盘掌舵响应直觉：按右转船头右偏，舵叶后缘可见摆向右舷。
- 自动收放帆开关打开后，转向过程中帆桁自动换舷、无抖动与瞬跳。
- 一键录制后切到 `replay`，回放轨迹与刚才的航行**肉眼一致**；回放时拖时间轴零抖动。
- 模式来回切换不丢位姿（`replay → simulation` 从当前帧续算，不弹回原点）。

---

## Slice 3：帆面动态 Shader、水花尾迹与 PBR 精雕

### 1. 本步改动范围

- `public/` 美术资产合流：按 `docs/project-brief.md` §4 接入标准写实包——`public/models/sailboat.glb`（刚体船模按 `BOAT_NODE_NAMES` 绑定挂点，缺省优雅回退程序化船模）、`public/models/buoy.glb`（航迹绕标浮标参照）、`public/env/ocean_golden.hdr`（1K 黄金时刻真实环境光）、`public/textures/{foam_noise,sail_weave,water_normal}.webp`。
- `src/scene/`：黄金时刻 18°–22° 侧逆光与地平线雾色对齐；主帆 / 前帆 vertex + fragment Shader（受风鼓胀 camber、失风抖振 luffing、换舷平滑过渡，叠加 `sail_weave.webp`）；船尾泡沫尾迹与船头飞溅粒子（接入 `foam_noise.webp`）；海面 Shader 融合 `water_normal.webp`；3D 风矢量箭头（真风 / 表观风）；`.glb` 材质反光与光照精调。
- `src/contracts/`：仅在必要时补充视觉参数类型（如帆面鼓胀系数、浮标位姿点）。

### 2. 明确不做什么（Non-Goals）

不改物理求解、遥测契约与 `BOAT_NODE_NAMES` / `BOAT_RIG_DIMENSIONS` 坐标系约定（Shader 与 `.glb` 只读遥测，不反向影响力学）；不把静态帆布固化进 `.glb`；不做后期处理管线大规模重构（复杂 DOF 等不在本切片）；不做导入映射（Slice 4）；不为视觉效果牺牲 §2 性能红线。

### 3. 自动化验收标准

- `pnpm check` + `pnpm build` 全绿。
- Vitest（纯函数部分）：帆面鼓胀系数随 `|AWA|` 与风速单调变化并有界；失风判定在顶风不可航区内触发、离开后关闭，且在边界处连续（无阶跃）；粒子发射率随 `sogMps` 单调、`sogMps = 0` 时为 `0`。
- Vitest：Shader uniform 装配函数输出全部 `Number.isFinite`，无 `NaN` 泄漏进 GPU。
- oxlint：新增 Shader / 粒子代码全部位于 `src/scene/`，未向 `src/domain` 注入 Three 依赖。

### 4. 肉眼视觉与交互验收标准

- 黄金时刻 18°–22° 侧逆光与 `.hdr` 反射自然落地：玻璃钢船身有海天高光，金属件反光清晰，甲板保持哑光质感，海天雾化无硬边。
- `.glb` 船体水线对齐 `y = 0`，龙骨与舵叶水下完整无穿模，`RudderPivot` 与 `BoomPivot` 随遥测联动准确；绕标浮标在航迹拐点提供清晰空间参照。
- 帆面顺风鼓胀饱满、顶风时抖振失风，换舷时帆面平滑翻转无穿插与爆闪，织物微纹自然可辨。
- 船尾留下随速度增强的泡沫尾迹，船头在高速 / 迎浪时有飞溅。
- 风矢量箭头方向与 HUD 风向读数一致（来风惯例不反向）。
- 开启全部特效与 `.glb` 模型后帧率仍稳定（1080p 下不掉出流畅区间），HUD 更新频率不变。

---

## Slice 4：协议解耦导入映射、实时曲线与全链路终验

### 1. 本步改动范围

- `src/adapters/`：任意 CSV / JSON 解析，`FieldMappingSpec` 驱动的规范化管线，`docs/data-contract.md` §4 全部降级公式实现，`fieldProvenance` 计算。
- `src/ui/`：文件上传 + 交互式「外部表头 → Canonical 字段」映射弹窗（单位选择器 `rad/deg`、`mps/knots/kmh`、`sec/ms/iso` + 实时预览）；HUD `derived` 角标；姿态 / 速度实时 sparkline 曲线。
- 全链路终验：自动化门禁 + 真实浏览器验证。

### 2. 明确不做什么（Non-Goals）

不新增物理特性与视觉特效；不做后端 / 持久化 / 账号；不做除 CSV / JSON 外的二进制协议（NMEA 等）；不改已锁定的坐标与符号约定；不为导入兼容性在 `domain` / `scene` / `store` 里写任何兜底。

### 3. 自动化验收标准

- `pnpm check` + `pnpm build` 全绿。
- Vitest 覆盖 `docs/data-contract.md` §4 **每一条**降级公式：
  - `(lat, lon)` → `(x, z)` 投影（已知经纬度差对应预期米数，`+X = 东`、`-Z = 北` 符号正确）；`(x,z)` 与 `(lat,lon)` 皆缺 → 行被拒绝并计入 validation error。
  - `timestampSec` 三形态（`sec` / `ms` / `iso`）统一平移起点为 `0`；时间回跳行被丢弃并产生 warning。
  - 差分求 `vx, vz, sogMps, cogRad`；`sogMps + headingRad` 无 `(vx, vz)` 时沿航向投影。
  - `headingRad` 在 `sogMps > 0.2` 时回退 `cogRad`，否则沿用上一有效值（起始为 `0`）。
  - 真风缺失 → `6.0 m/s` / `0.7854 rad` 且该列标 `derived`。
  - 表观风向量差 `v_aw = v_tw - v_boat`：静止船的 AWA 等于真风相对船头的来风角；船静止时 `apparentWindSpeedMps === trueWindSpeedMps`。
  - 自动收放帆帆角与 AWA 反号且钳位 `[-π/2, π/2]`；舵角由偏航率推导并钳位 `±35°`。
  - `waveHeightM` / `y` / `pitchRad` / `rollRad` 由波场与风压推导，平静海回落 `0`。
- Vitest：规范化输出的每一帧 20 字段全 `Number.isFinite`，零 `undefined` / `NaN`（属性级断言，不是整体 snapshot）。
- Vitest：`fieldProvenance` 判定正确 —— 整段实测列为 `measured`，出现过任意一次推导即为 `derived`。
- 真实浏览器验证：导入样例 CSV（缺列 + 异单位 + 脏行）→ 映射 → 回放全流程无控制台报错。

### 4. 肉眼视觉与交互验收标准

- 上传任意表头的 CSV / JSON，弹窗能逐列下拉映射到 Canonical 字段并选单位，预览区实时显示换算后的前若干行。
- 映射错误（必填位置缺失、单位选错导致数量级离谱）有清晰可读的提示，不静默吞掉。
- 导入后立即可在时间轴上回放，船的姿态与航迹符合数据语义。
- HUD 上推算字段带 `derived` 角标，实测字段不带；角标 hover 可见所用降级公式。
- 姿态 / 速度 sparkline 平滑滚动、与 HUD 数值同步，不拖慢主循环。
