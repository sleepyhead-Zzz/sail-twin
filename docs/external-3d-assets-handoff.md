# vela-sim 外部 3D 美术资产交接规格单（可选增强）

当前仓库内已通过 **Nano Banana AI 摄影级贴图 + Shader + 精细程序化建模 + WebAudio** 完成全部高性价比视听打磨（4 天气写实全景云、256 IBL、远景海岬与远岬灯塔、近岸港花岗岩护坡/风化柚木/混凝土 PBR + 红白旋转灯塔、三船型碳纤/涤纶帆 + 水平吃水标线 + 双面正向帆号、桅顶 Windex/尾旗、皮革舵轮/实时磁罗经/双速绞盘、纯 WebAudio 物理交互音效）。

以下是**仅剩真正需要外部 3D 工具（如混元 3D Studio + Blender）塑形的可选大件资产**。缺失这些文件不会产生任何 404 或功能降级；等你未来有空制作任意一个，丢入 `public/models/` 按下表 1 行修改即可即插即用。

---

## 通用坐标与工程验收铁律（全部 `.glb` 必守）

- **坐标系**：右手系米制（1 unit = 1 m），**船首/正前朝 `-Z`**，**右舷朝 `+X`**，**垂直向上 `+Y`**，**静水水线严格对齐 `y = 0`**。
- **材质与纹理**：单材质或按部件拆分 PBR（`baseColor` / `normal` / `roughness` / `metalness`），嵌入 WebP/JPEG 纹理（1K 足够），**不要使用 Draco/Meshopt 压缩**（本项目禁用 CDN 解码器）。
- **帆船模型铁律**：**严禁内置静态帆布与细钢索**（主帆、前帆、动索与 Windex 由 `ArticulatedRig` 动态 Shader 驱动）；刚体部件按 `BOAT_NODE_NAMES` 拆出以下节点并校准轴心：
  - `HullMesh`（船壳与甲板）、`KeelMesh`（水下龙骨）、`RudderPivot`（轴心在舵轴，子网格 `RudderBladeMesh`）、`MastGroup`（子网格 `MastMesh`）、`BoomPivot`（轴心在桅杆与横桁交点，子网格 `BoomMesh`）、`ForestayPivot`（前支索船首锚点）。

---

## 外部 3D 资产清单（按视觉增量优先级排序）

### 1. `public/models/sailboat-7m.glb` — 7m 开放式运动龙骨艇（对应 `trainer-7m`）
- **视觉价值**：替代当前由 11m 赛船等比缩放的 `trainer-7m`，呈现轻盈的开放驾驶舱、无高耸舱顶、流线型运动小艇体态（类似 J/70 / Melges 24）。
- **技术规格**：
  - 总长 `LOA = 7.0 m`（`z ∈ [-3.5, +3.5]`）、船宽 `Beam ≈ 2.25 m`、吃水 `Draft ≈ 1.45 m`、干舷 `≈ 0.72 m`、水线 `y = 0`；
  - 面数 `15k–35k tris`，体积 `<= 2.5 MB`；完整水下球鼻龙骨与悬挂舵叶，**无静态帆布、无细支索**。
- **混元 3D Studio Prompt**：
  - **EN**: `Modern 7-meter open-cockpit one-design racing sportboat keelboat (J/70 style), sleek low-profile white fiberglass hull with sky-blue bootstripe, wide open self-draining cockpit, low streamlined cuddy cabin, carbon mast and boom ONLY, complete underwater fin bulb keel and rudder blade, strictly NO sails, NO rigging wires, NO crew, clean maritime PBR materials, studio lighting, watertight game-ready 3D asset.`
  - **ZH**: `现代 7 米开放式驾驶舱单设计竞赛运动龙骨帆船（J/70 风格），流线低矮白色玻璃钢船壳配天蓝水线饰条，宽敞开放式驾驶舱与低矮流线小舱盖，仅保留碳纤维桅杆与横桁，包含完整水下球鼻鳍形龙骨与舵叶，严禁出现任何帆布、钢索和人物，写实 PBR 材质，适合游戏引擎的完整 3D 资产。`
- **代码接入（1 行）**：打开 [GlbSailboatModel.tsx](file:///home/sleepyhead/Code/sail-twin/src/scene/boat/GlbSailboatModel.tsx)，将 `VESSEL_MODEL_URLS["trainer-7m"]` 改为 `"/models/sailboat-7m.glb"`（并根据实测节点调整 `sailGeometry.ts` 帆形，如沿用 `createGlbRig` 则只需保证节点命名一致）。

---

### 2. `public/models/sailboat-13m.glb` — 13m 双舵轮远洋巡航艇（对应 `cruiser-13m`）
- **视觉价值**：呈现更宽厚饱满的船首、带折蓬防浪罩（Sprayhood）的优雅舱顶、柚木宽阔甲板与双舵轮船尾，与竞技 11m 赛船拉开气质。
- **技术规格**：
  - 总长 `LOA = 13.0 m`（`z ∈ [-6.5, +6.5]`）、船宽 `Beam ≈ 4.1 m`、吃水 `Draft ≈ 2.2 m`、干舷 `≈ 1.35 m`、水线 `y = 0`；
  - 面数 `25k–50k tris`，体积 `<= 3.0 MB`；同 `BOAT_NODE_NAMES` 节点规范，**无静态帆布、无细支索**。
- **混元 3D Studio Prompt**：
  - **EN**: `Modern 13-meter offshore cruising sailing yacht (Beneteau Oceanis / Hallberg-Rassy style), deep navy-blue fiberglass hull with warm gold waterline stripe, spacious teak deck, panoramic cabin windows, canvas cockpit sprayhood dodger, twin steering pedestals, aluminum mast and boom ONLY, full underwater fin keel and spade rudder, strictly NO sails, NO rigging wires, NO people, realistic marine PBR materials.`
  - **ZH**: `现代 13 米远洋巡航帆船游艇（博纳多 Oceanis 风格），深海蓝玻璃钢船壳配暖金水线饰条，宽阔柚木甲板，全景舷窗与驾驶舱防浪罩，双舵轮底座，仅保留铝合金桅杆与横桁，包含完整水下鳍形龙骨与舵叶，严禁出现任何帆布、钢索和人物，写实航海 PBR 材质。`
- **代码接入（1 行）**：将 [GlbSailboatModel.tsx](file:///home/sleepyhead/Code/sail-twin/src/scene/boat/GlbSailboatModel.tsx) 中的 `VESSEL_MODEL_URLS["cruiser-13m"]` 改为 `"/models/sailboat-13m.glb"`。

---

### 3. `public/models/committee-boat.glb` — 赛事起航裁判艇（对应 `start-committee` 航标）
- **视觉价值**：在迎顺风赛（`windward-leeward`）和三角赛（`triangle-regatta`）的起航线右端，用真实停泊的白色赛事裁判艇替代普通圆形浮标，赛事仪式感倍增。
- **技术规格**：
  - 总长 `8.5–10.0 m`、水线 `y = 0`、船首 `-Z`、带橙色起航旗杆座；单网格或静态组合即可；
  - 面数 `< 20k tris`，体积 `<= 1.8 MB`。
- **混元 3D Studio Prompt**：
  - **EN**: `Modern 9-meter sailing regatta race committee motorboat, white fiberglass hull with crisp orange race official stripes, compact wheelhouse cabin with radar arch and short signal flag mast, stainless railings and rubber fenders along hull sides, floating waterline ready, clean PBR marine materials, NO people, game-ready asset.`
  - **ZH**: `现代 9 米帆船赛事起航裁判机动艇，白色玻璃钢船体配醒目橙色赛事条纹，紧凑驾驶室带雷达拱架与短信号旗杆，不锈钢护栏与船侧黑色护舷，完整水线，写实 PBR 材质，无人物。`
- **代码接入**：在 [CourseMarks.tsx](file:///home/sleepyhead/Code/sail-twin/src/scene/effects/CourseMarks.tsx) 与 [TetheredBuoyBody.tsx](file:///home/sleepyhead/Code/sail-twin/src/scene/physics/TetheredBuoyBody.tsx) 按 `mark.role === "start-committee"` 分流加载 `/models/committee-boat.glb`。

---

### 4. `public/models/race-mark.glb` — 充气柱形赛事绕标（对应 `windward` / `wing` / `leeward`）
- **视觉价值**：区分国际帆船赛常用的高耸鲜橙/荧光黄充气柱形赛标与普通港口钢制浮标（现有 `buoy.glb` 保留给港口航道标）。
- **技术规格**：
  - 直径 `≈ 1.4 m`、水面以上高 `≈ 2.8 m`、水线 `y = 0`；
  - 面数 `< 4k tris`，体积 `<= 400 KB`。
- **混元 3D Studio Prompt**：
  - **EN**: `Inflatable cylindrical sailing regatta racing mark buoy, tall bright international-orange heavy-duty PVC vinyl cylinder with white horizontal reflective band and subtle seam panels, dark weighted collar at waterline base, realistic satin vinyl PBR material, zero text, game-ready low-poly 3D model.`
  - **ZH**: `帆船锦标赛专用高耸圆柱形充气绕标浮标，醒目国际橙色厚重 PVC 材质配白色反光环带与轻微充气拼接缝，水线处带深色配重环，写实半哑光 PVC PBR 材质，无文字，低面数游戏 3D 模型。`
- **代码接入**：在 [CourseMarks.tsx](file:///home/sleepyhead/Code/sail-twin/src/scene/effects/CourseMarks.tsx) 与 [TetheredBuoyBody.tsx](file:///home/sleepyhead/Code/sail-twin/src/scene/physics/TetheredBuoyBody.tsx) 按 `mark.role` 分流加载。
