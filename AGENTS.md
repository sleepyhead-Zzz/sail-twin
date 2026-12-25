# vela-sim — 工程红线

帆船数字孪生（`replay` / `simulation` / `training` / `live` 四模）。栈：React 19 + TS strict + Vite 8 + Tailwind v4 + R3F / Drei / Rapier / postprocessing + Zustand + i18next，门禁 oxlint / oxfmt / vitest。

## 1. 六层目录与单向依赖矩阵（`.oxlintrc.json` 机械强制）

| 层 | 允许依赖 | 允许框架 | 禁止 |
|---|---|---|---|
| `src/contracts` | 无 | 无 | 一切内部层与框架；唯一 SSOT（类型 / 常量 / 单位 / 纯 i18n 键与 `ReportLocalizer` 端口，零 UI 文案） |
| `src/domain` | `contracts` | 无 | React / Three / Zustand / i18next / postprocessing；只放纯 TS 数学与物理 |
| `src/adapters` | `contracts` `domain` | 无 | React / Three / Zustand / i18next / postprocessing；CSV / JSON / NMEA / GPX / Live WS / Worker / 存储 / 导出 |
| `src/store` | `contracts` | Zustand / React（仅 `useThrottledTelemetry`） | Three / i18next / postprocessing / domain / adapters / scene / ui |
| `src/scene` | `contracts` `domain` `store` | React / Three / R3F / Drei / Rapier / postprocessing / react-i18next | adapters / ui / App / main |
| `src/ui` | `contracts` `domain` `adapters` `store` | React / i18next / react-i18next | Three / postprocessing / Rapier / scene / App / main |

- `src/App.tsx` = 薄组合根：仅挂 `<SceneRoot />`（`@/scene`）+ `<HudRoot />`（`@/ui`），禁 import `domain` / `adapters` / `store` / `three` / `zustand` / `i18next` / `postprocessing`。
- `src/main.tsx` = 薄入口：仅允许 `react` / `react-dom` / `@/App` / `@/ui/i18n` / `./index.css`。
- 依赖只许自上而下，`import/no-cycle` 为 error；新增跨层 import 前先改矩阵，不许绕路。

## 2. 性能红线：`useFrame` 零 React 重渲染

- 60fps 帧数据**就地写入**（in-place mutate）`TelemetryChannel` / `ForceChannel` / `CollisionChannel` / `LiveBuffer` / `MultiVesselChannel`，每帧零对象分配。
- `useFrame` 内**严禁**调用 React `setState` 或 Zustand setter —— 一次都不行。
- HUD / 图表只经 10–15Hz 的 `useThrottledTelemetry` 消费；低频控制态走 `useAppStore`。

## 3. 代码卫生红线

- **防抖式兜底补丁禁入 `domain` / `scene` / `store`**：畸形外部输入、单位换算、缺字段回退**只在 `src/adapters/` 入口消化一次**；核心层靠严格类型 + Vitest 不变量断言兜底，不写运行时容错、不写空 `catch`。
- **爆炸半径控制**：修局部缺陷不得触发跨仓重构；不新增投机抽象、不实现未请求的功能；发现无关问题只记录不顺手改。
- 内部一律 SI（`m` / `m/s` / `rad` / `s`）；`knots` / `km/h` / `deg` / WGS84 `(lat, lon)` 只存在于 `adapters` 出入口与 `ui` 显示格式化。

## 4. 收尾强制门禁（缺一不可，必须真绿）

```bash
pnpm check   # format:check && lint && typecheck && test
pnpm build
```

禁用 `.skip` / `.only` / 空断言 / 弱化断言凑绿；未获授权不得 `git add` / `git commit`；不手改生成物。

## 5. 按需路由（需要时才读）

- `docs/architecture.md` — 四模状态机与切换语义、六层依赖矩阵、Store 八通道与五 Slice、锁定坐标系与物理管线、船体层级、四天气/三画质、五视角相机、五层音效与 UI 分层/懒加载架构。
- `docs/data-contract.md` — 六种 `DatasetSourceKind`、CSV/JSON/NMEA/GPX/Live WS 与 Web Worker 管线、`CanonicalTelemetryFrame` 20 字段表、`FieldProvenance`、共享降级公式与存储/流/本地化端口契约。
- `docs/assets-spec.md` — 唯一 3D/贴图/HDRI 美术规范 SSOT（对齐 `src/scene/assets.ts` 与全部 34 个 `public/` 资产）、四天气视觉锚点、`BOAT_NODE_NAMES` 节点树与 Blender 导出验收清单。
