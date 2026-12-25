# vela-sim — 工程红线

帆船数字孪生（仿真 / 回放双模）。栈：React 19 + TS strict + Vite 8 + Tailwind v4 + R3F / Drei / Rapier + Zustand，门禁 oxlint / oxfmt / vitest。

## 1. 六层目录与单向依赖矩阵（`.oxlintrc.json` 机械强制）

| 层 | 允许依赖 | 允许框架 | 禁止 |
|---|---|---|---|
| `src/contracts` | 无 | 无 | 一切内部层与框架；唯一 SSOT（类型 / 常量 / 单位） |
| `src/domain` | `contracts` | 无 | React / Three / Zustand；只放纯 TS 数学与物理 |
| `src/adapters` | `contracts` `domain` | 无 | React / Three / Zustand；CSV / JSON / Geo / 轨迹 / 导出 |
| `src/store` | `contracts` | Zustand / React（仅节流 hook） | Three / domain / adapters / scene / ui |
| `src/scene` | `contracts` `domain` `store` | Three / R3F / Drei / Rapier | adapters / ui |
| `src/ui` | `contracts` `domain` `adapters` `store` | React | Three / scene |

`src/App.tsx` = 薄组合根（**`.oxlintrc.json` 机械强制**）：只挂 `<SceneRoot />`（`@/scene`）+ `<HudRoot />`（`@/ui`），禁 import `domain` / `adapters` / `store` / `three` / `zustand`，零业务逻辑、零物理、零数据解析。
依赖只许自上而下，`import/no-cycle` 为 error；新增跨层 import 前先改矩阵，不许绕路。

## 2. 性能红线：`useFrame` 零 React 重渲染

- 60fps 帧数据**就地写入**（in-place mutate）`TelemetryChannel` 的 `liveFrame` 与定容 `RingBuffer`，每帧零对象分配。
- `useFrame` 内**严禁**调用 React `setState` 或 Zustand setter —— 一次都不行。
- HUD / 图表只经 10–15Hz 的 `useThrottledTelemetry` 消费；低频控制态走 `useAppStore`。

## 3. 代码卫生红线

- **防抖式兜底补丁禁入 `domain` / `scene` / `store`**：畸形外部输入、单位换算、缺字段回退**只在 `src/adapters/` 入口消化一次**；核心层靠严格类型 + Vitest 不变量断言兜底，不写运行时容错、不写空 `catch`。
- **爆炸半径控制**：修局部缺陷不得触发跨仓重构；不新增投机抽象、不实现未请求的功能；发现无关问题只记录不顺手改。
- 内部一律 SI（`m` / `m/s` / `rad` / `s`）；`knots` / `deg` / WGS84 `(lat, lon)` 只存在于 `adapters` 出入口与 `ui` 显示格式化。

## 4. 收尾强制门禁（缺一不可，必须真绿）

```bash
pnpm check   # format:check && lint && typecheck && test
pnpm build
```

禁用 `.skip` / `.only` / 空断言 / 弱化断言凑绿；未获授权不得 `git add` / `git commit`；不手改生成物。

## 5. 按需路由（需要时才读）

- `docs/project-brief.md` — 项目定位与背景、黄金时刻视觉锚点、标准写实美术资产清单与 `.glb` 验收规范。
- `docs/architecture.md` — 双模切换与数据流、锁定的世界/船体坐标系、`YXZ` 欧拉序与风帆舵符号一致性表、分层船体层级与 `.glb` 替换接口。
- `docs/data-contract.md` — `RawTelemetryRecord` → `CanonicalTelemetryFrame` 20 字段表、`FieldProvenance` 与全部缺字段降级公式。
- `docs/roadmap.md` — Slice 1–4 的改动范围、Non-Goals、自动化与肉眼验收标准。
