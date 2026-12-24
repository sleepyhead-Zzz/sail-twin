# vela-sim 数据契约：Raw → Canonical

## 1. 两段式契约边界

```
外部 CSV / JSON / 内置航迹
        │  列名任意、单位任意、字段可缺、可能含 NaN / 空串 / 乱序时间
        ▼
RawTelemetryRecord            （不可信输入，全字段 optional）
        │  src/adapters/ 规范化：列映射 → 单位换算 → 缺字段降级 → 校验
        ▼
CanonicalTelemetryFrame       （20 个严格必填的有限 SI 数值，零 undefined / 零 NaN）
        │
        ▼
contracts / domain / store / scene / ui   —— 只见 Canonical，不写任何容错
```

**铁律**：所有脏数据的消化**只发生一次，且只在 `src/adapters/`**。越过该边界后，任何字段都保证是 `Number.isFinite() === true` 的 SI 数值；核心层出现 `?? 0`、`isNaN` 判断、空 `catch` 即为违规。

## 2. `CanonicalTelemetryFrame` 20 字段表

| # | 字段 | 类型 | 单位 | 取值域 | 符号 / 语义 | 缺失时行为 |
|---|---|---|---|---|---|---|
| 1 | `timestampSec` | `number` | `s` | `>= 0`，单调非减 | 自数据集起点 `0` 计时 | **必填**，无法规范化则丢弃该行 |
| 2 | `x` | `number` | `m` | 有限 | `+X = 东` | 由 `(lat, lon)` 投影；皆缺 → 行校验失败 |
| 3 | `y` | `number` | `m` | 有限 | `+Y = 上`，MSL `y = 0` | `WaveFieldSampler(x, z, t)`，平静海回落 `0` |
| 4 | `z` | `number` | `m` | 有限 | `-Z = 北` | 由 `(lat, lon)` 投影；皆缺 → 行校验失败 |
| 5 | `headingRad` | `number` | `rad` | `[0, 2π)` | 自北顺时针罗经角 | 回退 `cogRad` 或沿用上一有效值 |
| 6 | `pitchRad` | `number` | `rad` | `[-π/2, +π/2]` | 船头上仰 `+` | 由波面纵向坡度导出 |
| 7 | `rollRad` | `number` | `rad` | `[-π/2, +π/2]` | 右舷横倾 `+` | 由横向表观风压 + 波面横向坡度导出 |
| 8 | `sogMps` | `number` | `m/s` | `>= 0` | 对地航速标量 | `hypot(vx, vz)` 或位置差分 |
| 9 | `cogRad` | `number` | `rad` | `[0, 2π)` | 对地航向（罗经角） | `atan2(vx, -vz)` 规范到 `[0, 2π)` |
| 10 | `vx` | `number` | `m/s` | 有限 | 世界东向分速 | 对 `x` 做差分，或沿 `headingRad` 投影 `sogMps` |
| 11 | `vy` | `number` | `m/s` | 有限 | 世界垂向分速 | 对 `y` 做差分，平静海回落 `0` |
| 12 | `vz` | `number` | `m/s` | 有限 | 世界 `+Z`（南）向分速 | 对 `z` 做差分，或沿 `headingRad` 投影 |
| 13 | `trueWindSpeedMps` | `number` | `m/s` | `>= 0` | 真风速 | 默认演示风 `6.0`，标 `derived` |
| 14 | `trueWindDirRad` | `number` | `rad` | `[0, 2π)` | **来风**罗经方位（`0` = 北风） | 默认演示风 `0.7854`（NE `45°`），标 `derived` |
| 15 | `apparentWindSpeedMps` | `number` | `m/s` | `>= 0` | 表观风速 | `‖v_aw‖`，见 §4.6 |
| 16 | `apparentWindAngleRad` | `number` | `rad` | `[-π, +π]` | 相对船头来风角，`+` = 右舷来风 | 由 `v_aw` 转入船体系，见 §4.6 |
| 17 | `rudderAngleRad` | `number` | `rad` | `[-0.6109, +0.6109]` | `+` = 右转 | 由偏航率导出并钳位，见 §4.8 |
| 18 | `mainSailAngleRad` | `number` | `rad` | `[-π/2, +π/2]` | `+` = 摆向右舷 | 自动收放帆曲线，见 §4.7 |
| 19 | `jibSailAngleRad` | `number` | `rad` | `[-π/2, +π/2]` | `+` = 摆向右舷 | 自动收放帆曲线，见 §4.7 |
| 20 | `waveHeightM` | `number` | `m` | 有限 | 该点波面相对 MSL 高程 | `WaveFieldSampler(x, z, t)`，平静海回落 `0` |

## 3. `TelemetryDataset` 与 `FieldProvenance`

以下类型与 `src/contracts/telemetry.ts` **逐字同步**（该文件为 SSOT，本节任何偏差均视为文档缺陷）：

```ts
// src/contracts/telemetry.ts
export type TelemetryFieldKey = (typeof TELEMETRY_FIELD_KEYS)[number]; // §2 的 20 个字段名
export type FieldSource = 'measured' | 'derived';
export type FieldProvenance = Readonly<Record<TelemetryFieldKey, FieldSource>>;
export type CanonicalTelemetryFrame = Readonly<Record<TelemetryFieldKey, number>>;
export type DatasetSourceKind = 'builtin' | 'recorded' | 'imported-csv' | 'imported-json';

export interface TelemetryDatasetMeta {
  readonly id: string;
  readonly name: string;
  readonly source: DatasetSourceKind;
  readonly durationSec: number;
  readonly frameCount: number;
  readonly originGeo: GeoCoord | null; // 投影锚点；非 lat/lon 来源为 null，不是 optional
}

export interface TelemetryDataset {
  readonly meta: TelemetryDatasetMeta;
  readonly fieldProvenance: FieldProvenance;
  readonly frames: readonly CanonicalTelemetryFrame[];
}
```

锁定要点（易错处逐条写死）：

- **元数据嵌套在 `meta` 之下**：访问一律写 `dataset.meta.source` / `dataset.meta.durationSec`，不存在 `dataset.source` 这类扁平别名；store 的 `activeDatasetMeta` 即 `dataset.meta`（`TelemetryDatasetMeta`），不含 `frames`、不含 `fieldProvenance`。
- **`frameCount` 是 `meta` 的必填字段**，构造数据集时必须等于 `frames.length`（Vitest 断言该一致性）。
- **`fieldProvenance` 与 `meta` / `frames` 同级**，挂在 `TelemetryDataset` 顶层，不在 `meta` 内。
- **溯源标量类型名为 `FieldSource`**（`'measured' | 'derived'`）；`FieldProvenance` 是**整表** `Readonly<Record<TelemetryFieldKey, FieldSource>>`，不是标量。
- `originGeo: GeoCoord | null`，其中 `GeoCoord = { readonly latDeg: number; readonly lonDeg: number }`（`src/contracts/coordinates.ts`），**不是** `readonly [number, number]` 元组、字段名不是 `originLatLon`。
- 导入来源按格式细分为 `'imported-csv' | 'imported-json'` 两枚，**不存在**笼统的 `'imported'`。

语义：

- `measured`：该字段**整段数据集**均来自外部实测列（含纯单位换算）。
- `derived`：只要该字段在规范化中**出现过任何一次**推导或回退，整列即标 `derived`（保守降级，不做逐帧混标）。
- **HUD 展示规则**：`derived` 字段在读数旁渲染一枚低调的「推」角标（Slice 4 交付），hover 显示所用降级公式名；`measured` 不加角标。目的是让观众一眼分清「真实传感器数据」与「为可视化补齐的推算值」，杜绝把推算值当实测展示。

## 4. Adapter 入口降级与回退公式（逐字段精确定义）

### 4.1 位置 `(x, z)`

`(x, z)` 缺失但 `(lat, lon)` 存在时，用局部切平面（equirectangular，经度按 `cos(lat0)` 缩放），锚点取**第一条有效定位** `(lat0, lon0)`，满足 `+X = 东`、`-Z = 北`：

```
x = R_earth · (lon - lon0) · cos(lat0)      // lon/lat 以 rad 参与计算
z = -R_earth · (lat - lat0)
R_earth = 6371008.8 m
```

`(x, z)` 与 `(lat, lon)` **双双缺失 → 直接拒绝该行并计入 validation error**（位置不可推测）。

### 4.2 `timestampSec`

接受三种形态并统一平移到起点 `0`：数值秒（原样）、毫秒（`/1000`）、ISO-8601（`Date.parse` 后 `/1000`）。要求**严格单调非减**：出现回跳或非有限值的行予以丢弃并发出 warning，不做插值修复。

### 4.3 速度 `vx, vz` 与 `sogMps, cogRad`

缺失时对 `(x, z, timestampSec)` 做有限差分：内部帧用中心差分，首尾帧用前向/后向差分。

```
sogMps = hypot(vx, vz)
cogRad = normalize2Pi(atan2(vx, -vz))       // 与 forward_h = (sin h, 0, -cos h) 同构
```

若 `sogMps` 与 `headingRad` 存在而 `(vx, vz)` 缺失，则沿航向投影：

```
vx = sogMps · sin(headingRad)
vz = -sogMps · cos(headingRad)
```

### 4.4 `headingRad`

当 `sogMps > 0.2 m/s` 时回退为 `cogRad`（低速时 COG 噪声过大不可用）；否则沿用上一有效 `headingRad`，数据集起始无有效值时取 `0`。

### 4.5 真风 `trueWindSpeedMps, trueWindDirRad`

缺失时回退默认演示风并标 `derived`：`trueWindSpeedMps = 6.0`、`trueWindDirRad = 0.7854`（东北风 NE `45°`，即风自 NE 吹来）。

### 4.6 表观风 `apparentWindSpeedMps, apparentWindAngleRad`

精确向量差，不用近似经验式。世界系真风速度向量与船速向量：

```
v_tw   = ( -V_tw · sin(trueWindDirRad), 0, +V_tw · cos(trueWindDirRad) )   // COMING FROM 惯例
v_boat = ( vx, 0, vz )
v_aw   = v_tw - v_boat
apparentWindSpeedMps = ‖v_aw‖
```

转入船体水平系（`forward_h`、`starboard_h` 见 architecture §3.4），取**来风**角：

```
aw_fwd  = v_aw · forward_h
aw_stbd = v_aw · starboard_h
apparentWindAngleRad = atan2(-aw_stbd, -aw_fwd)      // ∈ [-π, +π]，0 = 正顶风，+ = 右舷来风
```

### 4.7 帆角 `mainSailAngleRad, jibSailAngleRad`

缺失时按自动收放帆（auto-trim sheeting）曲线由 `apparentWindAngleRad` 推导：帆角与 AWA **符号相反**（右舷来风把帆吹向左舷），幅度随 `|AWA|` 从顶风到顺风单调增大，经过顶风不可航区（no-go zone）时以缓动过渡避免抖动与瞬跳，最终钳位至 `[-π/2, +π/2]`。前帆（jib）曲线较主帆略收紧。必须满足 architecture §3.5 的符号不变量。

### 4.8 `rudderAngleRad`

缺失时取与偏航率成正比、按前进速度归一化的值：

```
yawRate = d(headingRad)/dt                 // 走最短弧差分，避免 2π 跨越跳变
rudderAngleRad = clamp(k · yawRate / max(sogMps, v_min), -0.6109, +0.6109)
```

符号遵循「`+` = 右转（`headingRad` 增大）」。

### 4.9 `waveHeightM` 与 `y`

缺失时以 `WaveFieldSampler` 在 `(x, z, timestampSec)` 处采样；平静海（flat-sea）回退取 `0`。`y` 同源于该采样，保证船体垂向位置与波面一致。

### 4.10 姿态 `pitchRad, rollRad`

- `rollRad`：由横向表观风压推导（**与 `AWA` 符号相反** —— 右舷来风压向左舷横倾），叠加波面横向坡度，钳位 `±35°`。
- `pitchRad`：由 `(x, z)` 处波面**纵向**坡度推导。

## 5. `FieldMappingSpec`（Slice 4 导入映射）

描述「任意外部表头 → Canonical 字段」的映射与单位覆写，使协议彻底解耦：

```ts
// src/contracts/adapters.ts
export interface GeoMappingColumns {
  readonly latColumn?: string;
  readonly lonColumn?: string;
}

export interface FieldMappingSpec extends GeoMappingColumns {
  readonly columns: Partial<Record<TelemetryFieldKey, string>>; // Canonical 字段 ← 外部列名
  readonly units: {
    readonly angle?: InputAngleUnit; // 'rad' | 'deg'
    readonly speed?: InputSpeedUnit; // 'mps' | 'knots' | 'kmh'
    readonly time?: InputTimestampUnit; // 'sec' | 'ms' | 'iso'
  };
}
```

换算常量（与 `src/contracts/coordinates.ts` 同值）：`KNOTS_TO_MPS = 1852 / 3600 ≈ 0.5144444444444445`（**精确定义值，禁止在代码或测试里写截断的 `0.514444`**）、`1 km/h = 1/3.6 m/s`、`DEG_TO_RAD = π/180`、`ms → sec` 除 `1000`、`iso → sec` 经 `Date.parse`。未映射的 Canonical 字段一律走 §4 的降级公式并标 `derived`。
