<div align="center">

<img src="./public/favicon.svg" width="96" height="96" alt="Vela-Sim 标志" />

# Vela-Sim (`sail-twin`)

**基于 WebGL / WebAssembly 的 3D 帆船数字孪生 — 物理仿真、遥测回放、实训考核与实时流四模应用**

[English](./README.md) | **简体中文**

[![在线演示](https://img.shields.io/badge/在线演示-sail.sleepyhead.top-0ea5e9?style=flat-square&logo=cloudflareworkers&logoColor=white)](https://sail.sleepyhead.top)
[![Deploy to Cloudflare Workers](https://github.com/sleepyhead-Zzz/sail-twin/actions/workflows/deploy.yml/badge.svg)](https://github.com/sleepyhead-Zzz/sail-twin/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)](./LICENSE)
[![React 19](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=black)](https://react.dev)
[![Three.js](https://img.shields.io/badge/Three.js-R3F%20%2B%20Rapier-111827?style=flat-square&logo=threedotjs&logoColor=white)](https://threejs.org)

</div>

![Vela-Sim 黄金时刻 3D 帆船数字孪生主视图](./docs/assets/hero-golden-hour.jpg)

## 项目简介

**Vela-Sim** 是一个纯前端运行的 3D 帆船数字孪生 Web 应用，基于 React 19、TypeScript、Vite 8、React Three Fiber 与 Rapier 3D (WASM) 构建。应用面向浏览器交互演示与工程验证，在不依赖实船硬件传感器的前提下，以高质感 3D 渲染与强解耦遥测契约，在单页内闭环打通 6 自由度帆船物理仿真、离线与实时遥测复现、2D 战术海图与极线（Polar）复盘分析以及近岸实训考核，零后端依赖。

![Vela-Sim 专家复盘分析与 Polar 极线工作台](./docs/assets/workbench-view.zh-CN.jpg)

### 三种船型

![7 米运动艇、11 米碳纤赛船与 13 米巡航艇](./docs/assets/fleet.jpg)

### 天气与视角

|                             正午 · 7 m 运动艇                             |                           阵雨 · 13 m 巡航艇                            |
| :-----------------------------------------------------------------------: | :---------------------------------------------------------------------: |
|       ![正午晴空下的 7 米运动艇](./docs/assets/midday-trainer.jpg)        |      ![阵雨阴云下的 13 米巡航艇](./docs/assets/squall-cruiser.jpg)      |
|                           **暮夜 · 近岸训练港**                           |                        **落日 · 驾驶舱第一视角**                        |
| ![暮夜近岸港的灯塔光束与防波堤](./docs/assets/harbor-dusk-lighthouse.jpg) | ![上风舷驾驶舱里的舵轮、海图仪与碳纤帆](./docs/assets/cockpit-helm.jpg) |

![赛事起航线与裁判艇](./docs/assets/regatta-committee-boat.jpg)

以上均为应用内实时渲染画面。

## 核心特性

- **四模闭环引擎（仿真 / 回放 / 实训 / 实时流）**
  - **实时物理仿真**：按需懒加载的 Rapier 3D 刚体船模结合纯 TypeScript 编写的 8 分量 Gerstner 波场浮力、龙骨/舵水动力翼面、主帆/前帆气动升阻力、自动舵 PD 与一键换舷辅助，支持键盘、手柄与触控操舵控帆。
  - **多源遥测回放与实时接入**：内置确定性 60s 演示航迹，支持 **CSV / JSON / NMEA 0183 / GPX** 离线导入与自动列/逐列单位映射（Web Worker 后台零阻塞解析）、WebSocket 实时流客户端（`SignalK` / `JSON` / `NMEA-WS` 及离线模拟实船流）、IndexedDB 航次库以及 3D 幽灵船多船同场对比。
  - **实训考核与复盘工作台**：内置近岸训练港与赛事 5 项实训任务及 5 维度自动评分、懒加载 2D 战术海图与切风线、Polar 极线效率图、多通道同步时序回溯及可打印双语复盘报告。
- **写实近岸海景、精细船体工艺与赛场 3D 资产**
  - **四天气光照与可倒影海面**：正午 / 落日 / 阵雨 / 暮夜各有全景云穹顶与预烘焙环境光；海面倒映船体、云层与落日光路，带 V 形尾迹、消散泡沫、船首飞沫与雨滴涟漪，远处有山脊海岬与远岬灯塔。
  - **近岸训练港 PBR 与夜航灯效**：花岗岩防波堤、风化柚木栈桥、混凝土码头 PBR 贴图，配红白旋转灯塔光束、IALA 航道浮标与船体红/绿/白夜航信号灯。
  - **三船型专属船壳与驾驶舱**：7 m 运动艇、11 m 碳纤赛船与 13 m 巡航艇各有按真实尺寸建模的船体、甲板五金与动态缭绳，配 3Di 碳纤 / 涤纶动态帆面、气流线、双面正向帆号、桅顶 Windex 与尾旗；驾驶舱含舵轮、磁罗经、海图仪与绞盘，机位自动坐在上风舷。
  - **赛事起航裁判艇与充气绕标**：内置 9 m 起航裁判艇（`committee-boat.glb`，独立长方体船壳碰撞与艏向稳锚）与亮橙柱形充气赛标（`race-mark.glb`），按航标角色自动分流，港口航道保留钢制浮标（`buoy.glb`）。
  - **纯 WebAudio 物理海洋音效**：5 层程序化海洋环境音（风啸、涌浪、船首破浪、帆布失风扑动、阵雨）与 5 类交互音效（起航气笛、绞盘棘轮、换舷甩帆、绕标提示铃、碰撞闷响），零外部音频体积。
- **流畅渲染、全端触控适配与首访轻引导**
  - **不降画质的性能优化**：五金合批后，默认跟拍视角的 Draw Call 由 121 降至 67；切换天气不再编译新着色器。桌面默认原生高画质，仅在移动端或持续掉帧时平滑降载，手动选定画质后不再自动改动。
  - **零损画质首屏减负**：`TacticalChart2D`、`ProceduralSailboatModel`、`PhysicsWorld`（回放/实时流首屏零 Rapier WASM 下载）及全部工作台弹窗/抽屉按需 `React.lazy` 懒加载，首包 `index.js` 约 **`320 kB`（`~98 kB` gzip）**，首屏只下载当前船型，并以品牌启动封面过渡到首帧画面。
  - **桌面 / 平板 / 手机竖屏全响应式**：`>= 1024px` 保持单行零换行广电顶栏，`< 1024px` 自适应紧凑顶栏与折叠抽屉，手机竖屏默认收拢 3 项核心读数胶囊并由 `activeMobilePanel` 强制抽屉互斥，触控操舵按键热区 `>= 44px` 且支持长按连转。
  - **非遮挡式首访引导轻卡**：首次访问展示玻璃拟态欢迎轻卡（直达 30s 沉浸展演 / 亲自掌舵试航 / 自由探索回放），`localStorage` 持久化记住并融入统一 `ModalDialog` 与单层 `Escape` 退出栈。
- **60fps 零重渲染管道与机械强制六层架构**
  - 渲染帧循环（`useFrame`）零对象分配就地写入 `TelemetryChannel` / `ForceChannel` / `CollisionChannel` / `LiveBuffer` / `MultiVesselChannel`，杜绝每帧 React 重渲染；HUD 与分析面板通过 10–15Hz 节流订阅消费。
  - 通过 `.oxlintrc.json` 严格锁定 `contracts → domain → adapters → store → scene / ui` 单向依赖与 `import/no-cycle` 门禁，内部物理全程采用 SI 国际单位制，全链路中英双语且通过 **单元与 DOM 自动化测试**。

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

# 运行全量工程门禁（格式检查 + lint + 类型检查 + 单元与 DOM 测试）
pnpm check

# 构建生产静态产物（输出至 dist/）
pnpm build
```

## 部署说明（Cloudflare Workers）

本项目为纯前端静态 SPA（构建产物 `dist/` 约 9 MB，物理 WASM 按需懒加载、解析在浏览器 Web Worker 完成、零后端依赖），仓库已内置 [`wrangler.jsonc`](wrangler.jsonc)、[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) 与 [`public/_headers`](public/_headers) 分层缓存规则，支持直接部署到 **Cloudflare Workers Static Assets**。

如果你 Fork 本仓库并希望推送到 `main` 时自动部署到自己的 Cloudflare Workers：

1. _（可选）_ 如需修改 Worker 名称，直接编辑 [`wrangler.jsonc`](wrangler.jsonc) 中的 `"name"`（默认 `sail-twin`）。
2. 在 GitHub 仓库的 **Settings → Secrets and variables → Actions → Secrets** 中新增 2 个密钥：
   - `CLOUDFLARE_API_TOKEN` — 自定义 API 令牌，仅需最小权限 **Account → Workers Scripts → Edit**
   - `CLOUDFLARE_ACCOUNT_ID` — 你的 Cloudflare Account ID
3. 推送到 `main`（或手动触发 **Run workflow**）即可发布到 `https://<worker-name>.<subdomain>.workers.dev`，随后在 Cloudflare Dashboard（**Workers & Pages → `sail-twin` → Settings → Domains & Routes → Add → Custom Domain**）绑定自定义域名即可。
4. _（可选 — 3D 模型与 HDRI 全球边缘缓存）_ Cloudflare 默认 CDN 自动缓存扩展名不含 `.glb` 与 `.hdr`（`public/_headers` 会生效于浏览器缓存，但边缘节点会回源）。如需 1 分钟开启全球边缘节点命中，可在 Cloudflare Dashboard 的 **Caching → Cache Rules** 新增 1 条规则：
   - **匹配条件**：URI Path 开头为 `/models/` **或** URI Path 开头为 `/env/`
   - **缓存资格**：`Eligible for cache`
   - **Edge TTL**：`Use cache-control header if present`（自动遵循 `public/_headers` 策略）

## 技术文档

- [`docs/architecture.md`](docs/architecture.md) — 四模状态机与切换语义、六层依赖矩阵、Store 通道/Slice、锁定坐标系与物理管线、渲染/相机/音效与 UI 懒加载架构
- [`docs/data-contract.md`](docs/data-contract.md) — CSV/JSON/NMEA 0183/GPX/实时流与 Web Worker 管线、`CanonicalTelemetryFrame` 20 字段契约、共享降级公式与存储/流/本地化端口
- [`docs/assets-spec.md`](docs/assets-spec.md) — 唯一 3D/贴图/HDRI 美术规范 SSOT（对齐 `src/scene/assets.ts` 与全部 34 个 `public/` 资产）、四天气视觉锚点、`BOAT_NODE_NAMES` 节点树与 Blender 导出清单

## 美术资产致谢与第三方声明

- `public/env/ocean_golden.hdr`：1K 黄金时刻晴空环境贴图，来源 [Poly Haven](https://polyhaven.com/)（CC0）。
- `public/textures/water_normal.webp`：由 Three.js 官方 `waternormals.jpg` 转换而来（[three.js](https://github.com/mrdoob/three.js)，MIT License）。
- `public/models/{trainer-7m,racer-11m,cruiser-13m}.glb`：由 [`scripts/blender`](scripts/blender) 在 Blender 5.3 中生成的三种船壳；缺失 `.glb` 时仍有按需懒加载的程序化船模回退。
- `public/models/{committee-boat,race-mark,buoy}.glb`：Blender 制作的赛场与港口 PBR 模型。全部模型以高精度 Meshopt 压缩，不减面、不降贴图质量。
- `public/textures/`（18 张无缝 `.webp` 贴图）：4 天气全景云穹顶（`sky_clouds_*.webp`）、3Di 碳纤帆布（`sail_carbon.webp`）、10 张近岸港花岗岩/柚木/混凝土/灯塔 PBR 贴图（`harbor_*`、`lighthouse_tower_*`），以及无缝 `water_normal.webp`、`sea_foam.webp` 与 `sail_weave.webp`。

## License

基于 [MIT License](./LICENSE) 开源。
