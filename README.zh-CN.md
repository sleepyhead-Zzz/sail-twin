<div align="center">

# Vela-Sim (`sail-twin`)

**基于 WebGL / WebAssembly 的 3D 帆船数字孪生 — 物理仿真、遥测回放、实训考核与实时流四模应用**

[English](./README.md) | **简体中文**

[![在线演示](https://img.shields.io/badge/在线演示-sail.sleepyhead.top-0ea5e9?style=flat-square&logo=cloudflarepages&logoColor=white)](https://sail.sleepyhead.top)
[![Deploy to Cloudflare Pages](https://github.com/sleepyhead-Zzz/sail-twin/actions/workflows/deploy.yml/badge.svg)](https://github.com/sleepyhead-Zzz/sail-twin/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)](./LICENSE)
[![React 19](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=black)](https://react.dev)
[![Three.js](https://img.shields.io/badge/Three.js-R3F%20%2B%20Rapier-111827?style=flat-square&logo=threedotjs&logoColor=white)](https://threejs.org)

</div>

![Vela-Sim 黄金时刻 3D 帆船数字孪生主视图](./docs/assets/hero-golden-hour.jpg)

## 项目简介

**Vela-Sim** 是一个纯前端运行的 3D 帆船数字孪生 Web 应用，基于 React 19、TypeScript、Vite 8、React Three Fiber 与 Rapier 3D (WASM) 构建。应用面向浏览器交互演示与工程验证，在不依赖实船硬件传感器的前提下，以高质感 3D 渲染与强解耦遥测契约，在单页内闭环打通 6 自由度帆船物理仿真、离线与实时遥测复现、2D 战术海图与极线（Polar）复盘分析以及近岸实训考核，零后端依赖。

![Vela-Sim 专家复盘分析与 Polar 极线工作台](./docs/assets/workbench-view.jpg)

### 场景与细节亮点

|                             近岸港暮夜航行与旋转灯塔                              |                              第一人称驾驶舱与 3Di 碳纤帆                              |                              赛事起航线与裁判艇 / 充气绕标                              |
| :-------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------: |
| ![近岸训练港暮夜灯塔光束与花岗岩防波堤](./docs/assets/harbor-dusk-lighthouse.jpg) | ![驾驶舱 6 辐皮革舵轮、磁罗经座、绞盘与 3Di 碳纤帆布](./docs/assets/cockpit-helm.jpg) | ![迎顺风赛起航线起航裁判艇与亮橙柱形充气赛标](./docs/assets/regatta-committee-boat.jpg) |

## 核心特性

- **四模闭环引擎（仿真 / 回放 / 实训 / 实时流）**
  - **实时物理仿真**：按需懒加载的 Rapier 3D 刚体船模结合纯 TypeScript 编写的 8 分量 Gerstner 波场浮力、龙骨/舵水动力翼面、主帆/前帆气动升阻力、自动舵 PD 与一键换舷辅助，支持键盘、手柄与触控操舵控帆。
  - **多源遥测回放与实时接入**：内置确定性 60s 演示航迹，支持 **CSV / JSON / NMEA 0183 / GPX** 离线导入与自动列/逐列单位映射（Web Worker 后台零阻塞解析）、WebSocket 实时流客户端（`SignalK` / `JSON` / `NMEA-WS` 及离线模拟实船流）、IndexedDB 航次库以及 3D 幽灵船多船同场对比。
  - **实训考核与复盘工作台**：内置近岸训练港与赛事 5 项实训任务及 5 维度自动评分、懒加载 2D 战术海图与切风线、Polar 极线效率图、多通道同步时序回溯及可打印双语复盘报告。
- **写实近岸海景、精细船体工艺与赛场 3D 资产**
  - **AI 四天气全景云空与远景海岬**：正午 / 落日金光 / 阵雨 / 暮夜 4 档天气均配备 AI 无缝全景云穹顶、256 采样 IBL 环境光、远景山脊海岬与远岬灯塔，以及多层级海面 Shader、船头水花与船尾泡沫尾迹。
  - **近岸训练港 PBR 与夜航灯效**：花岗岩防波堤、风化柚木栈桥、混凝土码头 PBR 贴图，配红白旋转灯塔光束、IALA 航道浮标与船体红/绿/白夜航信号灯。
  - **三船型工艺与驾驶舱微距**：7 m 运动艇、11 m 碳纤赛船与 13 m 巡航艇均支持 3Di 碳纤/涤纶动态帆面、水平吃水标线、双面正向帆号、桅顶 Windex/尾旗，以及 6 辐皮革舵轮、实时磁罗经座与不锈钢自尾绞盘。
  - **赛事起航裁判艇与充气绕标**：内置 Blender 5.3.1 精建的 9 m 起航裁判艇（`committee-boat.glb`，独立长方体船壳碰撞与艏向稳锚）与亮橙柱形充气赛标（`race-mark.glb`），按航标角色自动分流，港口航道保留钢制浮标（`buoy.glb`）。
  - **纯 WebAudio 物理海洋音效**：5 层程序化海洋环境音（风啸、涌浪、船首破浪、帆布失风扑动、阵雨）与 5 类交互音效（起航气笛、绞盘棘轮、换舷甩帆、绕标提示铃、碰撞闷响），零外部音频体积。
- **首屏提速、全端触控适配与首访轻引导**
  - **零损画质首屏减负**：`TacticalChart2D`、`ProceduralSailboatModel`、`PhysicsWorld`（回放/实时流首屏零 Rapier WASM 下载）及全部工作台弹窗/抽屉按需 `React.lazy` 懒加载，首包 `index.js` 压缩至约 **`291 kB`（`~88 kB` gzip）**，并辅以 `<link rel="preload">` 并行预拉与非阻塞 3D 加载胶囊。
  - **桌面 / 平板 / 手机竖屏全响应式**：`>= 1024px` 保持单行零换行广电顶栏，`< 1024px` 自适应紧凑顶栏与折叠抽屉，手机竖屏默认收拢 3 项核心读数胶囊并由 `activeMobilePanel` 强制抽屉互斥，触控操舵按键热区 `>= 44px` 且支持长按连转。
  - **非遮挡式首访引导轻卡**：首次访问展示玻璃拟态欢迎轻卡（直达 30s 沉浸展演 / 亲自掌舵试航 / 自由探索回放），`localStorage` 持久化记住并融入统一 `ModalDialog` 与单层 `Escape` 退出栈。
- **60fps 零重渲染管道与机械强制六层架构**
  - 渲染帧循环（`useFrame`）零对象分配就地写入 `TelemetryChannel` / `ForceChannel` / `CollisionChannel` / `LiveBuffer` / `MultiVesselChannel`，杜绝每帧 React 重渲染；HUD 与分析面板通过 10–15Hz 节流订阅消费。
  - 通过 `.oxlintrc.json` 严格锁定 `contracts → domain → adapters → store → scene / ui` 单向依赖与 `import/no-cycle` 门禁，内部物理全程采用 SI 国际单位制，全链路中英双语且通过 **`736` 项单元与 DOM 自动化测试（`59` 个测试文件）**。

## 目录架构

```text
src/
├── contracts/   # 唯一事实源（类型、常量、SI 单位、坐标系与纯 i18n 端口）
├── domain/      # 纯 TypeScript 帆船气动/水动、翼面、波场、航线、实训与极线计算
├── adapters/    # CSV / JSON / NMEA 0183 / GPX / 实时流、Web Worker、IndexedDB 与报告导出
├── store/       # 5 个 Zustand Slice 与 60fps 零分配遥测 / 受力 / 碰撞 / 实时流通道
├── scene/       # Three.js / R3F / Drei / 懒加载 Rapier 3D 场景、海面/帆面着色器、5 视角与音效
└── ui/          # 节流 HUD、领航/专家双视图、懒加载 2D 海图、Polar 工作台与统一 ModalDialog
```

## 快速开始

环境要求：**Node.js `>= 22.12`**（推荐 `24`）与 **`pnpm@12.21.0`**。

```bash
# 安装依赖
pnpm install

# 启动本地开发服务器
pnpm dev

# 运行全量工程门禁（格式检查 + lint + 类型检查 + 736 项单元与 DOM 测试）
pnpm check

# 构建生产静态产物（输出至 dist/）
pnpm build
```

## 部署说明（Cloudflare Pages）

本项目为纯前端静态 SPA（构建产物 `dist/` 约 9 MB，物理 WASM 按需懒加载、解析在浏览器 Web Worker 完成、零后端依赖），仓库已内置 [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) 与 [`public/_headers`](public/_headers) 分层缓存规则。

如果你 Fork 本仓库并希望推送到 `main` 时自动部署到自己的 Cloudflare Pages：

1. 在 Cloudflare 创建一个空的 Direct Upload **Pages** 项目（默认名称 `sail-twin`）。
2. 在 GitHub 仓库的 **Settings → Secrets and variables → Actions → Secrets** 中新增 2 个密钥：
   - `CLOUDFLARE_API_TOKEN` — 自定义 API 令牌，仅需最小权限 **Account → Cloudflare Pages → Edit**
   - `CLOUDFLARE_ACCOUNT_ID` — 你的 Cloudflare Account ID
3. _（可选）_ 如果你的 Cloudflare Pages 项目名不是 `sail-twin`，在 **Actions → Variables** 中新增变量 `CLOUDFLARE_PAGES_PROJECT` 即可覆盖默认值。
4. _（可选 — 3D 模型与 HDRI 全球边缘缓存）_ Cloudflare 默认 CDN 自动缓存扩展名不含 `.glb` 与 `.hdr`（`public/_headers` 会生效于浏览器缓存，但边缘节点会回源）。如需 1 分钟开启全球边缘节点命中，可在 Cloudflare Dashboard 的 **Caching → Cache Rules** 新增 1 条规则：
   - **匹配条件**：URI Path 开头为 `/models/` **或** URI Path 开头为 `/env/`
   - **缓存资格**：`Eligible for cache`
   - **Edge TTL**：`Use cache-control header if present`（自动遵循 `public/_headers` 策略）

## 技术文档

- [`docs/architecture.md`](docs/architecture.md) — 四模状态机与切换语义、六层依赖矩阵、Store 通道/Slice、锁定坐标系与物理管线、渲染/相机/音效与 UI 懒加载架构
- [`docs/data-contract.md`](docs/data-contract.md) — CSV/JSON/NMEA 0183/GPX/实时流与 Web Worker 管线、`CanonicalTelemetryFrame` 20 字段契约、共享降级公式与存储/流/本地化端口
- [`docs/assets-spec.md`](docs/assets-spec.md) — 唯一 3D/贴图/HDRI 美术规范 SSOT（对齐 `src/scene/assets.ts` 与全部 26 个 `public/` 资产）、四天气视觉锚点、`BOAT_NODE_NAMES` 节点树与 Blender 导出清单

## 美术资产致谢与第三方声明

- `public/env/ocean_golden.hdr`：1K 黄金时刻晴空环境贴图，来源 [Poly Haven](https://polyhaven.com/)（CC0）。
- `public/textures/water_normal.webp`：由 Three.js 官方 `waternormals.jpg` 转换而来（[three.js](https://github.com/mrdoob/three.js)，MIT License）。
- `public/models/sailboat.glb` 与 `public/models/buoy.glb`：面向 WebGL 实时 PBR 渲染校准的 3D 模型资产；缺失 `.glb` 时场景仍内置按需懒加载的程序化船模与浮标回退。
- `public/models/committee-boat.glb` 与 `public/models/race-mark.glb`：使用本机 Blender 5.3.1 制作与校准的无 Draco/Meshopt 压缩赛场 PBR 3D 模型。
- `public/textures/`（18 张无缝 `.webp` 贴图）：4 天气全景云穹顶（`sky_clouds_*.webp`）、3Di 碳纤帆布（`sail_carbon.webp`）、10 张近岸港花岗岩/柚木/混凝土/灯塔 PBR 贴图（`harbor_*`、`lighthouse_tower_*`），以及无缝 `water_normal.webp`、`foam_noise.webp` 与 `sail_weave.webp`。

## License

基于 [MIT License](./LICENSE) 开源。
