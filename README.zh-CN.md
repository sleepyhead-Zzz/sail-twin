<div align="center">

# Vela-Sim (`sail-twin`)

**基于 WebGL / WebAssembly 的 3D 帆船数字孪生 — 实时物理仿真与多源遥测回放双模应用**

[English](./README.md) | **简体中文**

[![在线演示](https://img.shields.io/badge/在线演示-sail.sleepyhead.top-0ea5e9?style=flat-square&logo=cloudflarepages&logoColor=white)](https://sail.sleepyhead.top)
[![Deploy to Cloudflare Pages](https://github.com/sleepyhead-Zzz/sail-twin/actions/workflows/deploy.yml/badge.svg)](https://github.com/sleepyhead-Zzz/sail-twin/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)](./LICENSE)
[![React 19](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=black)](https://react.dev)
[![Three.js](https://img.shields.io/badge/Three.js-R3F%20%2B%20Rapier-111827?style=flat-square&logo=threedotjs&logoColor=white)](https://threejs.org)

</div>

![Vela-Sim 黄金时刻 3D 帆船数字孪生主视图](./docs/assets/hero-golden-hour.jpg)

## 项目简介

**Vela-Sim** 是一个纯前端运行的 3D 帆船数字孪生 Web 应用，基于 React 19、TypeScript、Vite 8、React Three Fiber 与 Rapier 3D (WASM) 构建。应用无需任何后端服务，在浏览器内即可完成 6 自由度帆船物理仿真、离线与实时遥测复现、2D 战术海图与极线（Polar）复盘分析以及近岸实训考核。

![Vela-Sim 专家复盘分析与 Polar 极线工作台](./docs/assets/workbench-view.jpg)

## 核心特性

- **双模闭环引擎（仿真 / 回放 / 实训 / 实时流）**
  - **实时物理仿真**：Rapier 3D 刚体船模结合纯 TypeScript 编写的多分量 Gerstner 波场浮力、龙骨/舵水动力学、主帆/前帆空气动力学与自动舵 PD 控制器，支持键盘、手柄与屏幕操舵控帆。
  - **多源遥测回放与实时接入**：内置确定性 60s 演示航迹，支持 CSV / JSON / GPX 离线导入与自动列/单位映射（Web Worker 后台零阻塞解析）、WebSocket / NMEA 实时流客户端、IndexedDB 航次库以及 3D 幽灵船多船同场对比。
  - **实训考核与复盘工作台**：内置近岸训练港实训任务与自动评分、带切风线的 2D 战术海图、Polar 极线效率图、多通道同步时序回溯及可打印复盘报告。
- **写实海面渲染与 3D AR 叠加层**
  - 黄金时刻 HDRI 环境光照、四天气昼夜预设（正午 / 落日金光 / 阵雨 / 暮夜）、多层级海面 Shader、船头水花与船尾泡沫尾迹、动态帆面鼓胀与迎风抖振 Shader，并支持按需切换 3D 气流线、力学矢量与禁风弧可视化。
- **60fps 零重渲染遥测管道**
  - 渲染帧循环（`useFrame`）零对象分配就地写入 `liveFrame` 与定容 `RingBuffer`，杜绝每帧 React 重渲染；HUD 与分析面板通过 10–15Hz 节流订阅消费。
- **机械强制的六层单向依赖架构**
  - 通过 `.oxlintrc.json` 严格锁定 `contracts → domain → adapters → store → scene / ui` 单向依赖与 `import/no-cycle` 门禁。核心物理全程采用 SI 国际单位制，所有外部脏数据仅在 `src/adapters/` 边界一次性归一化。
- **全链路中英双语**：内置简体中文与英文界面切换及静态文案完整性校验。

## 目录架构

```text
src/
├── contracts/   # 唯一事实源（类型、常量、单位、坐标系与国际化键契约）
├── domain/      # 纯 TypeScript 帆船气动/水动物理、Gerstner 波场与极线计算
├── adapters/    # CSV / JSON / GPX / NMEA 解析、Web Worker、IndexedDB 与报告导出
├── store/       # Zustand 低频控制态与 60fps RingBuffer 遥测通道
├── scene/       # Three.js / R3F / Drei / Rapier 3D 场景、海面/帆面着色器与相机
└── ui/          # 节流 HUD、领航/专家双视图、2D 战术海图与 Polar 复盘工作台
```

## 快速开始

环境要求：**Node.js `>= 22.12`**（推荐 `24`）与 **`pnpm@12.21.0`**。

```bash
# 安装依赖
pnpm install

# 启动本地开发服务器
pnpm dev

# 运行全量工程门禁（格式检查 + lint + 类型检查 + 600+ 单元与 DOM 测试）
pnpm check

# 构建生产静态产物（输出至 dist/）
pnpm build
```

## 部署说明（Cloudflare Pages）

本项目为纯前端静态 SPA（构建产物 `dist/` 约 8 MB，物理 WASM 内联、解析在浏览器 Web Worker 完成、零后端依赖），仓库已内置 [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) 与 [`public/_headers`](public/_headers) 分层缓存规则。

如果你 Fork 本仓库并希望推送到 `main` 时自动部署到自己的 Cloudflare Pages：

1. 在 Cloudflare 创建一个空的 Direct Upload **Pages** 项目（默认名称 `sail-twin`）。
2. 在 GitHub 仓库的 **Settings → Secrets and variables → Actions → Secrets** 中新增 2 个密钥：
   - `CLOUDFLARE_API_TOKEN` — 自定义 API 令牌，仅需最小权限 **Account → Cloudflare Pages → Edit**
   - `CLOUDFLARE_ACCOUNT_ID` — 你的 Cloudflare Account ID
3. _（可选）_ 如果你的 Cloudflare Pages 项目名不是 `sail-twin`，在 **Actions → Variables** 中新增变量 `CLOUDFLARE_PAGES_PROJECT` 即可覆盖默认值。

## 技术文档

- [`docs/project-brief.md`](docs/project-brief.md) — 项目定位、视觉美学锚点与 `.glb` 美术资产规范
- [`docs/architecture.md`](docs/architecture.md) — 双模架构、坐标系与欧拉序约定、分层船体与模型替换接口
- [`docs/data-contract.md`](docs/data-contract.md) — `RawTelemetryRecord` → `CanonicalTelemetryFrame` 契约与缺字段降级公式
- [`docs/roadmap.md`](docs/roadmap.md) — 迭代切片规划与验收标准

## 美术资产致谢与第三方声明

- `public/env/ocean_golden.hdr`：1K 黄金时刻晴空环境贴图，来源 [Poly Haven](https://polyhaven.com/)（CC0）。
- `public/textures/water_normal.webp`：由 Three.js 官方 `waternormals.jpg` 转换而来（[three.js](https://github.com/mrdoob/three.js)，MIT License）。
- `public/models/sailboat.glb` 与 `public/models/buoy.glb`：面向 WebGL 实时 PBR 渲染校准的 3D 模型资产；缺失 `.glb` 时场景仍内置完整程序化船模与浮标回退。
- `public/textures/foam_noise.webp` 与 `public/textures/sail_weave.webp`：程序化合成的无缝平铺贴图。

## License

基于 [MIT License](./LICENSE) 开源。
