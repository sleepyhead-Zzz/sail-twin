# vela-sim 数据契约：多源接入、Canonical 帧与端口规范

本文锁定外部异构遥测接入边界、`CanonicalTelemetryFrame` 20 字段契约、共享 §4 降级公式，以及存储、实时流与报告本地化端口。所有类型定义以 `src/contracts/` 为唯一 SSOT，本文与之 1:1 保持同步。

---

## 1. 两段式契约边界与 SI 隔离铁律

```text
CSV / JSON / NMEA 0183 / GPX / Live WebSocket (SignalK / JSON / NMEA-WS)
        │  异构列名、异构单位、字段缺失、乱序时间、校验和异常
        ▼
RawTelemetryRecord / 协议帧（不可信输入）
        │  src/adapters/（Web Worker 后台解析或实时解码器）
        │  列映射 → 单位换算 → 共享 frameSynthesizer §4 降级 → 严格有限值校验
        ▼
CanonicalTelemetryFrame（20 个严格必填有限 SI 数值，零 undefined / 零 NaN）
        │
        ▼
contracts / domain / store / scene / ui  —— 只消费 Canonical，零容错兜底
```

- **单次消化铁律**：一切脏输入、单位换算与缺字段回退**只在 `src/adapters/` 入口消化一次**；越界后每个字段保证满足 `isFiniteTelemetryFrame(frame) === true`。
- **SI 边界**：内部一律 SI（`m` / `m/s` / `rad` / `s`），包括磁偏角 `magneticVariationRad`（钳位 `[-π/6, π/6]`）、`sailingStory` 与 `CoachingCue`；`knots` / `km/h` / `deg` / WGS84 `(latDeg, lonDeg)` 仅出现在 `adapters` 出入口与 `ui` 展示格式化。

---

## 2. 六种数据源与解析 / 流式接入管线

### 2.1 `DatasetSourceKind`（`src/contracts/telemetry.ts`）

```ts
export type DatasetSourceKind =
  | "builtin"
  | "recorded"
  | "imported-csv"
  | "imported-json"
  | "imported-nmea"
  | "imported-gpx";
```

### 2.2 离线文件解析与 Web Worker 管线

| 格式 (`TelemetryFormat`) | 实现目录 / 文件                                                                      | 能力说明                                                                                                                                                            |
| ------------------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `csv` / `json`           | `src/adapters/csv/`（`parser.ts` / `mapping.ts` / `demoCsv.ts` / `index.ts`）        | 自动识别分隔符（`,` / `;` / `\t`）与 JSON/JSONL/NDJSON，按 `FieldMappingSpec`（含每列独立 `columnUnits` 覆写）归一化并输出结构化诊断报告（`TelemetryImportReport`） |
| `nmea`                   | `src/adapters/nmea/`（`sentences.ts` / `coalescer.ts` / `demoNmea.ts` / `index.ts`） | 解析 NMEA 0183 文本日志（支持 `RMC` / `VTG` / `HDT` / `HDM` / `MWV` / `MWD` / `XDR` / `RSA` 8 类语句），校验 `$` / `!` 帧头与 `*HH` XOR 校验和，按时间片归并成帧    |
| `gpx`                    | `src/adapters/gpxAdapter.ts`                                                         | 纯 TypeScript GPX 1.1 `<trkpt>` 解析器（零 `DOMParser` 依赖，在浏览器/Worker/Node 行为完全一致），同时支持回出 GPX / CSV / JSON                                     |

- **Web Worker 协议（`src/adapters/workerClient.ts` + `workers/parseTelemetry.worker.ts` + `workers/telemetryWorkerProtocol.ts`）**：
  - 提供 `inspectTelemetryAsync`（表头、前 20 行预览、分隔符检测与智能字段映射推荐）与 `parseTelemetryAsync` 两个异步入口；内置硬体积守卫 `MAX_TELEMETRY_FILE_BYTES = 50 MiB`。
  - 环境不支持 Module Worker（如 Node / 测试 / 受限 CSP）时自动无损回落至 `inspectTelemetrySync` / `parseTelemetrySync`；区分预期格式错误 `TelemetryParseError` / `SyntaxError`（转报 `"unreadable"`）与未预期内部异常（向上抛出，不吞 Bug）。
  - Worker 崩溃（`onerror` / `onmessageerror`）或调用 `disposeTelemetryWorker()` 时，所有挂起请求以 `TelemetryWorkerError` 确定性 reject。

### 2.3 实时流接入与 `TelemetryStreamPort`（`src/contracts/live.ts` + `src/adapters/live/`）

```ts
export type LiveProtocol = "simulated" | "signalk" | "json" | "nmea-ws";
export type LiveStreamStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "degraded"
  | "error";

export interface TelemetryStreamPort {
  connect(config: LiveConnectionConfig): void;
  disconnect(): void;
  getStatus(): LiveStreamStatus;
  getStats(): LiveStreamStats;
  onFrame(listener: LiveFrameListener): () => void;
  onStatus(listener: LiveStatusListener): () => void;
}
```

- `createTelemetryStreamPort()` 统一封装 4 种协议：`simulated`（离线确定性模拟实船流，默认 `5 Hz`）与 3 种 WebSocket 协议（`signalk` Delta、`json` 遥测对象、`nmea-ws` 实时 NMEA 0183 语句）。
- `wsTransport.ts` 管理指数退避重连（默认 `1000ms → 15000ms`）、静默降级超时（默认 `3000ms` 标 `"degraded"`）、滑窗接收帧率 `computeRxHz` 与结构化本地化错误码（`LiveStreamErrorCode`）。
- 实时解码器（`decoders.ts` + `signalKDecoder.ts`）与离线批处理导入器**共享 `src/adapters/frameSynthesizer.ts`**，保证实时流与离线文件的 §4 推导公式和物理常量完全一致。

---

## 3. `CanonicalTelemetryFrame` 20 字段表

| #   | 字段                   | 单位  | 取值域               | 符号 / 语义               | 缺失时降级行为（标 `derived`）                                     |
| --- | ---------------------- | ----- | -------------------- | ------------------------- | ------------------------------------------------------------------ |
| 1   | `timestampSec`         | `s`   | `>= 0`，单调非减     | 自起点 `0` 计时           | 必填；不可规范化或时间回跳则丢弃该行                               |
| 2   | `x`                    | `m`   | 有限                 | 世界 `+X = 东`            | 由 `(latDeg, lonDeg)` 切平面投影；双缺拒绝该行                     |
| 3   | `y`                    | `m`   | 有限                 | 世界 `+Y = 上`（MSL `0`） | `WaveFieldSampler(x, z, t)`，平静海回落 `0`                        |
| 4   | `z`                    | `m`   | 有限                 | 世界 `-Z = 北`            | 由 `(latDeg, lonDeg)` 切平面投影；双缺拒绝该行                     |
| 5   | `headingRad`           | `rad` | `[0, 2π)`            | 自北顺时针罗经角          | `sogMps > 0.2` 回退 `cogRad`，否则沿用上一有效值（起始 `0`）       |
| 6   | `pitchRad`             | `rad` | `[-π/2, +π/2]`       | 船头上仰 `+`              | `atan(bowSlope)`（由波面纵向坡度导出）                             |
| 7   | `rollRad`              | `rad` | `[-π/2, +π/2]`       | 右舷横倾 `+`              | 表观风侧压 + 波面横向坡度，钳位 `±35°`                             |
| 8   | `sogMps`               | `m/s` | `>= 0`               | 对地航速标量              | `hypot(vx, vz)`                                                    |
| 9   | `cogRad`               | `rad` | `[0, 2π)`            | 对地航向（罗经角）        | `normalizeAngle2Pi(atan2(vx, -vz))`                                |
| 10  | `vx`                   | `m/s` | 有限                 | 世界东向分速              | 位置差分，或按 `sogMps` 沿 `cogRad` / 轨迹方位 / `headingRad` 投影 |
| 11  | `vy`                   | `m/s` | 有限                 | 世界垂向分速              | 对 `y` 做差分，平静海回落 `0`                                      |
| 12  | `vz`                   | `m/s` | 有限                 | 世界南向（`+Z`）分速      | 同 `vx`                                                            |
| 13  | `trueWindSpeedMps`     | `m/s` | `>= 0`               | 真风速                    | 默认演示风 `6.0`                                                   |
| 14  | `trueWindDirRad`       | `rad` | `[0, 2π)`            | 来风罗经角（`0` = 北风）  | 默认演示风 `π/4`（NE `45°`）                                       |
| 15  | `apparentWindSpeedMps` | `m/s` | `>= 0`               | 表观风速                  | `‖v_tw - v_boat‖`                                                  |
| 16  | `apparentWindAngleRad` | `rad` | `[-π, +π]`           | 相对船头来风角，`+` 右舷  | 由 `v_aw` 转入船体水平系求 `atan2(-aw_stbd, -aw_fwd)`              |
| 17  | `rudderAngleRad`       | `rad` | `[-0.6109, +0.6109]` | `±35°`，`+` 右转          | 由最短弧偏航率与航速归一化推导并钳位                               |
| 18  | `mainSailAngleRad`     | `rad` | `[-π/2, +π/2]`       | `+` 摆向右舷              | `WindModel.computeAutoSailTrim(AWA)`                               |
| 19  | `jibSailAngleRad`      | `rad` | `[-π/2, +π/2]`       | `+` 摆向右舷              | `WindModel.computeAutoSailTrim(AWA)`                               |
| 20  | `waveHeightM`          | `m`   | 有限                 | 该点相对 MSL 波高         | `WaveFieldSampler(x, z, t)`，平静海回落 `0`                        |

---

## 4. `TelemetryDataset`、`FieldProvenance` 与 `CourseSpec`（零双轨兼容）

### 4.1 `TelemetryDataset` 与 `TelemetryDatasetMeta`（`src/contracts/telemetry.ts`）

```ts
export type FieldSource = "measured" | "derived";
export type FieldProvenance = Readonly<Record<TelemetryFieldKey, FieldSource>>;

export type DatasetAutoName =
  | { readonly kind: "recorded"; readonly stamp: string }
  | { readonly kind: "live"; readonly stamp: string }
  | { readonly kind: "mission"; readonly missionId: MissionId; readonly stamp: string };

export interface TelemetryDatasetMeta {
  readonly id: string;
  readonly name: string;
  readonly source: DatasetSourceKind;
  readonly durationSec: number;
  readonly frameCount: number;
  readonly originGeo: GeoCoord | null;
  readonly seaState?: DatasetSeaState;
  readonly autoName?: DatasetAutoName;
  readonly courseId?: string;
}

export interface TelemetryDataset {
  readonly meta: TelemetryDatasetMeta;
  readonly fieldProvenance: FieldProvenance;
  readonly frames: readonly CanonicalTelemetryFrame[];
}
```

- **唯一槽位约定（已清除全部历史双轨兼容）**：海况只存在 `dataset.meta.seaState`（不再存在顶层 `dataset.seaState`）；航线关联只通过 `dataset.meta.courseId`；自动命名航次携带结构化 `dataset.meta.autoName` 以便随中英文切换实时本地化显示。
- **`FieldProvenance` 判定规则**：整段数据集全部来自实测（含纯单位换算）标 `"measured"`；只要任一帧触发推导或回退，整列保守标 `"derived"`，并在 HUD 读数旁显示 `DerivedBadge`。

### 4.2 `CourseSpec`（`src/contracts/course.ts`）

```ts
export interface CourseSpec {
  readonly id: string;
  readonly name: string;
  readonly presetId: CoursePresetId; // "windward-leeward" | "triangle-regatta" | "nearshore-harbor" | "custom"
  readonly description?: string;
  readonly marks: readonly CourseMarkSpec[]; // 唯一绕标侧字段: roundingSide: "port" | "starboard" | "gate"
  readonly obstacles: readonly HarborObstacleSpec[];
  readonly startGate?: CourseGateSpec;
  readonly finishGate?: CourseGateSpec;
  readonly boundary?: CourseBoundarySpec; // { centerX, centerZ, radiusM }
  readonly spawnPose?: CourseSpawnPose; // { x, z, headingRad }
}
```

已彻底删除旧版 `startLine`、`boundsRadiusM`、`CourseMarkSpec.rounding` 别名，全仓统一读取 `startGate` / `boundary` / `roundingSide`。

---

## 5. 共享 §4 降级公式（`src/adapters/frameSynthesizer.ts`）

1. **地理投影 `(latDeg, lonDeg) → (x, z)`**：锚定首条有效定位 `(lat0, lon0)`，跨国际日期变更线经 `wrapLongitudeDeltaDeg` 规范化：`x = R_earth · Δlon_rad · cos(lat0)`、`z = -R_earth · Δlat_rad`（`EARTH_RADIUS_M = 6_371_008.8`）。
2. **时间戳规范化**：支持 `sec` / `ms`（`/1000`）/ `iso`（`Date.parse / 1000`），统一平移至起点 `0`；严格单调非减，回跳行丢弃并记录 warning。
3. **水平速度与航向（`deriveHorizontalVelocity` / `deriveCogRad` / `deriveHeadingRad`）**：实测 `sogMps` 优先结合 `cogRad` → 位置差分方位（位移速率 `> 1e-4 m/s`）→ `headingRad` 投影；否则使用位置差分。`headingRad` 缺失时在 `sogMps > 0.2 m/s` 回退 `cogRad`，否则沿用上一有效航向。
4. **真风与表观风**：真风缺省取 `DEFAULT_WIND_PARAMS`（`6.0 m/s`, `π/4 rad`）；表观风通过精确向量差 `v_aw = v_tw - v_boat` 投影至船体水平系求 `apparentWindSpeedMps` 与 `apparentWindAngleRad`。
5. **帆角与舵角**：帆角由 `WindModel.computeAutoSailTrim(AWA)` 推导，与 AWA 严格反号；舵角 `deriveRudderAngleRad` 取 `clamp(RUDDER_PER_YAW_M * yawRate / max(sogMps, 0.5), -MAX_RUDDER_RAD, +MAX_RUDDER_RAD)`，其中 `RUDDER_PER_YAW_M = 0.65 * BOAT_RIG_DIMENSIONS.loaM`。
6. **波面与姿态**：`sampleWaveAtHeading` 在 `(x, z, t)` 处采样波高与船首/右舷坡度；`pitchRad = clamp(atan(bowSlope), -π/2, +π/2)`；`rollRad = clamp(-sin(AWA) * 0.39 * (AWS / 8)^2 - |sin(AWA)| * 0.4 * crossSlope, -35°, +35°)`。

---

## 6. 导入映射、持久化与报告本地化端口

### 6.1 `FieldMappingSpec`（`src/contracts/adapters.ts`）

```ts
export type FieldUnitOverride = InputAngleUnit | InputSpeedUnit | InputTimestampUnit;

export interface FieldMappingSpec extends GeoMappingColumns {
  readonly columns: Partial<Record<TelemetryFieldKey, string>>;
  readonly units: {
    readonly angle?: InputAngleUnit; // "rad" | "deg"
    readonly speed?: InputSpeedUnit; // "mps" | "knots" | "kmh"
    readonly time?: InputTimestampUnit; // "sec" | "ms" | "iso"
  };
  /** 单字段独立单位覆写，优先级高于全局 `units`。 */
  readonly columnUnits?: Partial<Record<TelemetryFieldKey, FieldUnitOverride>>;
}
```

换算常量全部引用 `src/contracts/coordinates.ts`：`KNOTS_TO_MPS = 0.5144444444444445`（`1852 / 3600`，禁止截断为 `0.514444`）、`METERS_PER_NM = 1852`、`MPS_TO_KMH = 3.6`、`DEG_TO_RAD = π / 180`。

### 6.2 `VoyageRepository`（`src/contracts/adapters.ts` + `src/adapters/storage/`）

本地优先异步存储端口（`list` / `get` / `save` / `rename` / `delete` / `clear`）：浏览器端由 `indexedDbRepository.ts` 持久化航次、自定义航线与实训成绩单，测试或隐私模式无损回退 `memoryRepository.ts`，入库数据经 `validators.ts` 严格结构校验。

### 6.3 `ReportLocalizer`（`src/contracts/i18n.ts` + `src/adapters/report/`）

`exportScorecardHtml(...)`（`src/adapters/report/index.ts`，拆分 `formatters.ts` / `svgPlots.ts` / `htmlTemplate.ts`）不硬编码任何自然语言文案，而是接收来自 `src/ui/i18n/reportLocalizer.ts` 构造的 `ReportLocalizer` 端口实例，按当前语言与 `speedUnit` 渲染可打印 HTML 复盘报告与内嵌 SVG 轨迹/极速图。
