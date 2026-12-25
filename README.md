# Vela-Sim (`sail-twin`)

基于 WebGL / WebAssembly 的 3D 帆船数字孪生应用，支持**实时物理仿真**与**多源遥测回放**双模无缝切换。

- **在线演示**：[https://sail.sleepyhead.top](https://sail.sleepyhead.top)
- **技术栈**：React 19 · TypeScript · Vite 8 · Tailwind CSS v4 · Three.js / React Three Fiber / Drei · Rapier (WASM) · Zustand · Vitest · oxlint / oxfmt

## 核心特性

- **双模闭环引擎**：
  - **仿真模式（Simulation）**：基于 Rapier 3D 刚体与独立风帆空气动力学 / 船体水动力学模型，支持舵角、主帆/前帆收放与风场参数实时交互。
  - **回放与训练模式（Replay / Training）**：支持内置航迹、离线 CSV / JSON / GPX 遥测导入与自动字段映射（Web Worker 后台零阻塞解析）、近岸训练港实训考核、3D 幽灵船对比及 2D / Polar 分析工作台。
- **写实海洋与大气渲染**：黄金时刻 HDRI 环境光照、四天气昼夜切换、多层级海面 Shader、船尾泡沫尾迹与破浪水花粒子、程序化动态帆面鼓胀与迎风抖振 Shader。
- **60fps 零重渲染遥测管道**：渲染帧循环（`useFrame`）零对象分配就地写入定容环形缓冲（`RingBuffer`），UI / HUD 通过 10–15Hz 节流订阅消费，保证高帧率流畅度。
- **机械强制的六层单向依赖架构**：通过 `.oxlintrc.json` 严格隔离 `contracts → domain → adapters → store → scene / ui`，全部内部物理计算统一采用 SI 国际单位制。

## 目录架构

```text
src/
├── contracts/   # 唯一事实源（类型、常量、单位与坐标系契约，零外部依赖）
├── domain/      # 纯 TypeScript 帆船气动/水动物理与极线计算
├── adapters/    # CSV / JSON / GPX 解析、坐标转换、Web Worker 与导出适配
├── store/       # Zustand 控制态与 60fps 遥测通道（RingBuffer）
├── scene/       # R3F / Three.js / Rapier 3D 场景、海面与动态索具
└── ui/          # 节流 HUD、控制面板、训练评估与 2D/Polar 工作台
```

## 快速开始

环境要求：Node.js `>= 22.12`（推荐 `24`）与 `pnpm@12.21.0`。

```bash
# 安装依赖
pnpm install

# 启动本地开发服务器
pnpm dev

# 运行全量工程门禁（格式检查 + lint + 类型检查 + 单元测试）
pnpm check

# 构建生产静态产物（输出至 dist/）
pnpm build
```

## 部署说明

本项目为纯前端静态 SPA（物理 WASM 内联、解析在浏览器 Web Worker 完成、零后端依赖），通过 [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) 在每次推送到 `main` 分支时自动执行 `pnpm check` 与 `pnpm build`，并经由 Wrangler 直接发布至 Cloudflare Pages，配合 [`public/_headers`](public/_headers) 对 3D 模型与贴图进行分层缓存控制。

## 技术文档

- [`docs/project-brief.md`](docs/project-brief.md) — 项目定位、视觉美学锚点与 `.glb` 美术资产规范
- [`docs/architecture.md`](docs/architecture.md) — 双模架构、坐标系与欧拉序约定、分层船体与模型替换接口
- [`docs/data-contract.md`](docs/data-contract.md) — 遥测数据契约与缺字段降级推导公式
- [`docs/roadmap.md`](docs/roadmap.md) — 迭代切片规划与验收标准

## License

[MIT](./LICENSE)
