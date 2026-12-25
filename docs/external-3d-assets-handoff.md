# vela-sim 外部 3D 美术资产交接规格单（可选增强）

当前仓库内已通过 **Nano Banana AI 摄影级贴图 + Shader + Blender 5.3.1 赛场 3D 资产 + 精细程序化建模 + WebAudio** 完成全部高性价比视听打磨（4 天气写实全景云、256 IBL、远景海岬与远岬灯塔、近岸港花岗岩护坡/风化柚木/混凝土 PBR + 红白旋转灯塔、三船型碳纤/涤纶帆 + 水平吃水标线 + 双面正向帆号、桅顶 Windex/尾旗、皮革舵轮/实时磁罗经/双速绞盘、纯 WebAudio 物理交互音效，以及第一档赛场 3D 资产 `committee-boat.glb` 与 `race-mark.glb`）。

以下记录**外部 3D 资产的当前状态与第二档可选帆船大件交接规格**。缺失第二档文件不会产生任何 404 或功能降级；等你未来有空制作任意一个，丢入 `public/models/` 按下表 1 行修改即可即插即用。

---

## 通用坐标与工程验收铁律（全部 `.glb` 必守）

- **坐标系**：右手系米制（1 unit = 1 m），**船首/正前朝 `-Z`**，**右舷朝 `+X`**，**垂直向上 `+Y`**，**静水水线严格对齐 `y = 0`**。
- **材质与纹理**：单材质或按部件拆分 PBR（`baseColor` / `normal` / `roughness` / `metalness`），嵌入 WebP/JPEG 纹理（1K 足够），**不要使用 Draco/Meshopt 压缩**（本项目禁用 CDN 解码器）。
- **帆船模型铁律**：**严禁内置静态帆布与细钢索**（主帆、前帆、动索与 Windex 由 `ArticulatedRig` 动态 Shader 驱动）；刚体部件按 `BOAT_NODE_NAMES` 拆出以下节点并校准轴心：
  - `HullMesh`（船壳与甲板）、`KeelMesh`（水下龙骨）、`RudderPivot`（轴心在舵轴，子网格 `RudderBladeMesh`）、`MastGroup`（子网格 `MastMesh`）、`BoomPivot`（轴心在桅杆与横桁交点，子网格 `BoomMesh`）、`ForestayPivot`（前支索船首锚点）。

---

## 外部 3D 资产清单（分层进度与规格）

### 第一档（Tier 1 — 赛场核心资产）：已完成 ✅

#### 1. `public/models/committee-boat.glb` — 赛事起航裁判艇（对应 `start-committee` 航标）✅ 已完成
- **当前状态**：已通过本机 **Blender 5.3.1** 建模并入库 `public/models/committee-boat.glb`（`290.0 KB`，`8,044 tris`，无 Draco/Meshopt 压缩，船首 `-Z`、右舷 `+X`、静水水线严格对齐 `y = 0`）。
- **实测规格**：总长 `LOA = 9.00 m`（`z ∈ [-4.50, +4.50]`）、船壳型宽 `Beam = 2.90 m`（含 3 对船侧黑色圆柱护舷总宽 `3.20 m`）、吃水 `0.655 m`、干舷 `≈ 1.05 m`、桅顶旗杆高 `4.69 m`；含白色深 V 玻璃钢船体、国际橙赛事斜纹与深蓝防污底漆、前倾挡风玻璃紧凑驾驶室、雷达拱架/雷达罩/探照灯/VHF 天线、不锈钢前后护栏、后甲板计时台与救生圈、醒目橙色 RC 起航信号旗。
- **代码接入**：`CourseMarks.tsx` 与 `TetheredBuoyBody.tsx` 按 `mark.role === "start-committee"` 分流加载 `/models/committee-boat.glb` 并匹配 9 m 艇体刚体碰撞与稳重锚泊动力学（`buoy.glb` 保留给港口航道浮标）。

---

#### 2. `public/models/race-mark.glb` — 充气柱形赛事绕标（对应 `windward` / `wing` / `leeward`）✅ 已完成
- **当前状态**：已通过本机 **Blender 5.3.1** 建模并入库 `public/models/race-mark.glb`（`72.6 KB`，`2,636 tris`，无 Draco/Meshopt 压缩，中心原点、静水水线严格对齐 `y = 0`）。
- **实测规格**：柱体直径 `≈ 1.40 m`（含两侧黑色回收提手 `1.47 m`）、水面以上高 `2.80 m`、水下配重裙边与锚环深 `0.45 m`；饱和国际橙半哑光 PVC 柱体（带水平充气拼缝压痕、圆顶回收环与充气阀）、中上部高对比白色反光环带、水线深炭灰配重裙边。
- **代码接入**：`CourseMarks.tsx` 与 `TetheredBuoyBody.tsx` 按 `mark.role` 对 `windward` / `wing` / `leeward` 绕标分流加载 `/models/race-mark.glb`。

---

### 第二档（Tier 2 — 独立船型专属船体，可选增强）：待制作 ⏳

#### 3. `public/models/sailboat-7m.glb` — 7m 开放式运动龙骨艇（对应 `trainer-7m`）⏳ 待制作
- **视觉价值**：替代当前由 11m 赛船等比缩放的 `trainer-7m`，呈现轻盈的开放驾驶舱、无高耸舱顶、流线型运动小艇体态（类似 J/70 / Melges 24）。
- **技术规格**：
  - 总长 `LOA = 7.0 m`（`z ∈ [-3.5, +3.5]`）、船宽 `Beam ≈ 2.25 m`、吃水 `Draft ≈ 1.45 m`、干舷 `≈ 0.72 m`、水线 `y = 0`；
  - 面数 `15k–35k tris`，体积 `<= 2.5 MB`；完整水下球鼻龙骨与悬挂舵叶，**无静态帆布、无细支索**。
- **混元 3D Studio Prompt**：
  - **EN**: `Modern 7-meter open-cockpit one-design racing sportboat keelboat (J/70 style), sleek low-profile white fiberglass hull with sky-blue bootstripe, wide open self-draining cockpit, low streamlined cuddy cabin, carbon mast and boom ONLY, complete underwater fin bulb keel and rudder blade, strictly NO sails, NO rigging wires, NO crew, clean maritime PBR materials, studio lighting, watertight game-ready 3D asset.`
  - **ZH**: `现代 7 米开放式驾驶舱单设计竞赛运动龙骨帆船（J/70 风格），流线低矮白色玻璃钢船壳配天蓝水线饰条，宽敞开放式驾驶舱与低矮流线小舱盖，仅保留碳纤维桅杆与横桁，包含完整水下球鼻鳍形龙骨与舵叶，严禁出现任何帆布、钢索和人物，写实 PBR 材质，适合游戏引擎的完整 3D 资产。`
- **代码接入（1 行）**：打开 [GlbSailboatModel.tsx](file:///home/sleepyhead/Code/sail-twin/src/scene/boat/GlbSailboatModel.tsx)，将 `VESSEL_MODEL_URLS["trainer-7m"]` 改为 `"/models/sailboat-7m.glb"`（并根据实测节点调整 `sailGeometry.ts` 帆形，如沿用 `createGlbRig` 则只需保证节点命名一致）。

---

#### 4. `public/models/sailboat-13m.glb` — 13m 双舵轮远洋巡航艇（对应 `cruiser-13m`）⏳ 待制作
- **视觉价值**：呈现更宽厚饱满的船首、带折蓬防浪罩（Sprayhood）的优雅舱顶、柚木宽阔甲板与双舵轮船尾，与竞技 11m 赛船拉开气质。
- **技术规格**：
  - 总长 `LOA = 13.0 m`（`z ∈ [-6.5, +6.5]`）、船宽 `Beam ≈ 4.1 m`、吃水 `Draft ≈ 2.2 m`、干舷 `≈ 1.35 m`、水线 `y = 0`；
  - 面数 `25k–50k tris`，体积 `<= 3.0 MB`；同 `BOAT_NODE_NAMES` 节点规范，**无静态帆布、无细支索**。
- **混元 3D Studio Prompt**：
  - **EN**: `Modern 13-meter offshore cruising sailing yacht (Beneteau Oceanis / Hallberg-Rassy style), deep navy-blue fiberglass hull with warm gold waterline stripe, spacious teak deck, panoramic cabin windows, canvas cockpit sprayhood dodger, twin steering pedestals, aluminum mast and boom ONLY, full underwater fin keel and spade rudder, strictly NO sails, NO rigging wires, NO people, realistic marine PBR materials.`
  - **ZH**: `现代 13 米远洋巡航帆船游艇（博纳多 Oceanis 风格），深海蓝玻璃钢船壳配暖金水线饰条，宽阔柚木甲板，全景舷窗与驾驶舱防浪罩，双舵轮底座，仅保留铝合金桅杆与横桁，包含完整水下鳍形龙骨与舵叶，严禁出现任何帆布、钢索和人物，写实航海 PBR 材质。`
- **代码接入（1 行）**：将 [GlbSailboatModel.tsx](file:///home/sleepyhead/Code/sail-twin/src/scene/boat/GlbSailboatModel.tsx) 中的 `VESSEL_MODEL_URLS["cruiser-13m"]` 改为 `"/models/sailboat-13m.glb"`。
