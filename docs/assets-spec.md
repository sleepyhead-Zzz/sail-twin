# vela-sim 美术资产与 3D 工程规范（SSOT）

本文是 `vela-sim`（`sail-twin`）全仓唯一的 3D 模型、贴图、HDRI 与视觉锚点规范，**1:1 对齐 [`src/scene/assets.ts`](../src/scene/assets.ts)、[`src/contracts/boat.ts`](../src/contracts/boat.ts) 与 `public/` 全部 34 个静态资产文件**。所有缺失 `.glb` 的场景均具备零崩溃程序化回退。

---

## 1. 四天气视觉美学锚点与材质规范

应用提供 **`midday` / `golden`（默认）/ `squall` / `dusk`** 4 套完整沿海气象与光照锚点，定义在 [`src/scene/sky/atmosphere.ts`](../src/scene/sky/atmosphere.ts) 与 [`src/scene/sky/SkyDome.tsx`](../src/scene/sky/SkyDome.tsx)：

| 预设 (`WeatherPresetId`) | 太阳高度 / 方位  | 云穹顶贴图 (`SKY_CLOUD_TEXTURE_URLS`) | IBL 环境光                                                   | 特色视觉要素                                                      |
| ------------------------ | ---------------- | ------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------- |
| `midday`                 | `58°` / `145°`   | `sky_clouds_midday.webp`              | 程序化天空 IBL                                               | 明亮晴空积云、清澈湛蓝海面、低雾密度（`0.0014`）                  |
| `golden`                 | `10.5°` / `268°` | `sky_clouds_golden.webp`              | `ocean_golden.hdr`（Poly Haven 1K，偏航对齐 `HDRI_YAW_RAD`） | 低角度落日、海面金色光路、云底受光、逆光帆面透光                  |
| `squall`                 | `28°` / `120°`   | `sky_clouds_squall.webp`              | 程序化天空 IBL                                               | 低垂阴云、GPU 雨丝与雨滴涟漪、高雾密（`0.0052`）、航行灯半亮      |
| `dusk`                   | `9°` / `225°`    | `sky_clouds_dusk.webp`                | 程序化天空 IBL                                               | 星空与天际余晖、月光海面、旋转灯塔光束、IALA 航道闪灯与全亮航行灯 |

四套环境光由 [`SkyLight.tsx`](../src/scene/sky/SkyLight.tsx) 各预烘焙一次后仅切换贴图；灯光与雨幕常驻场景、只调强度，因此切换天气不会触发着色器重编译。

### 写实质感底线

- **单次 ACES Filmic 色调映射**：所有自定义 Shader 输出线性 HDR，渲染器固定 `NoToneMapping`，仅在 `<EffectComposer>` 末端执行 `ACES_FILMIC`（Bloom 阈值 `1.15` 防海面过曝）。
- **四层材质反光对比**：玻璃钢船壳清漆高光、柚木甲板哑光温润、碳纤桅杆与不锈钢索具高金属度、近岸港花岗岩/风化柚木/混凝土三套 PBR 贴图与红白灯塔塔身。
- **动态帆布（严禁烘焙进 `.glb`）**：由 [`src/scene/boat/sailShader.ts`](../src/scene/boat/sailShader.ts) 程序化高细分网格 + 织物贴图驱动受风鼓胀（camber）、迎风抖振（luffing）、换舷翻转、水平吃水标线（draft stripes）、双面正向帆号与 3 档缩帆视觉缩放（`1.0 / 0.78 / 0.58`）：
  - `racer-11m`：3Di 碳纤膜（`sail_carbon.webp`）+ 逆光烟色透射（`filmTransmission`）+ 青色吃水标线；
  - `trainer-7m`：洁白运动涤纶（`sail_weave.webp`）+ 亮青帆顶色块；
  - `cruiser-13m`：暖白远洋涤纶（`sail_weave.webp`）+ 岩灰标线。
- **海面**：[`OceanSurface.tsx`](../src/scene/ocean/OceanSurface.tsx) 解析求交绘制船体倒影与投影（`boatMirror.ts`，零额外渲染通道）、倒映同一套云穹顶；尾迹为开尔文 V 形波脊加船尾消散泡沫（`WakeAndSpray.tsx`），泡沫贴图三通道为 R 丝网消散、G 大块斑、B 气泡。
- **远景地标与近岸港**：远景山脊海岸线与远岬灯塔（`DistantCoastline.tsx`）；近岸港（`NearshoreHarbor.tsx`）仅在港口航线激活时按需挂载，避免外海模式预分配材质。

---

## 2. `public/` 全量 34 资产清单（1:1 同步 `src/scene/assets.ts`）

### 2.1 环境贴图与 3D 模型（7 个）

| 路径                               | `assets.ts` 常量                | 实测体积 | 来源 / 说明                                                                 |
| ---------------------------------- | ------------------------------- | -------: | --------------------------------------------------------------------------- |
| `public/env/ocean_golden.hdr`      | `ENV_ASSETS.oceanGoldenHdr`     | `1.1 MB` | Poly Haven 1K 黄金时刻沿海晴空 HDRI（CC0，`#?RADIANCE`）                    |
| `public/models/trainer-7m.glb`     | `MODEL_ASSETS.trainer7mGlb`     | `871 KB` | 7 m 运动艇专属船壳（舵柄操舵）                                              |
| `public/models/racer-11m.glb`      | `MODEL_ASSETS.racer11mGlb`      | `804 KB` | 11 m 碳纤赛船专属船壳（双舵轮、船首斜桅）；默认船型，由 `index.html` 预加载 |
| `public/models/cruiser-13m.glb`    | `MODEL_ASSETS.cruiser13mGlb`    | `844 KB` | 13 m 巡航艇专属船壳（防浪罩、双舵轮、藏蓝船壳）                             |
| `public/models/buoy.glb`           | `MODEL_ASSETS.buoyGlb`          |  `19 KB` | 钢制港口航道 / 起航旗标浮标（`channel` / `start-pin` / `custom`）           |
| `public/models/race-mark.glb`      | `MODEL_ASSETS.raceMarkGlb`      |  `25 KB` | 充气柱形赛事绕标（`windward` / `wing` / `leeward`）                         |
| `public/models/committee-boat.glb` | `MODEL_ASSETS.committeeBoatGlb` | `116 KB` | 9 m 赛事起航裁判艇（`start-committee`）                                     |

### 2.2 贴图资产（18 个 `.webp`）

| 路径                                           | `assets.ts` 常量                       | 实测体积 | 用途                                                                                      |
| ---------------------------------------------- | -------------------------------------- | -------: | ----------------------------------------------------------------------------------------- |
| `public/textures/water_normal.webp`            | `TEXTURE_ASSETS.waterNormal`           | `210 KB` | Three.js `waternormals.jpg`（MIT）转存，海面高频碎波法线                                  |
| `public/textures/sea_foam.webp`                | `TEXTURE_ASSETS.seaFoam`               | `272 KB` | 四边无缝 1024² 海沫（`scripts/blender/foam_texture.py` 生成；尾迹、船首水花与防波堤水裙） |
| `public/textures/sail_weave.webp`              | `TEXTURE_ASSETS.sailWeave`             |  `24 KB` | 无缝 Ripstop Dacron 帆布微纹（`trainer-7m` / `cruiser-13m`）                              |
| `public/textures/sail_carbon.webp`             | `TEXTURE_ASSETS.sailCarbon`            |  `61 KB` | 3Di 碳纤维网格层压帆布贴图（`racer-11m`）                                                 |
| `public/textures/sky_clouds_midday.webp`       | `TEXTURE_ASSETS.skyCloudsMidday`       |  `29 KB` | 正午上半球全景云穹顶                                                                      |
| `public/textures/sky_clouds_golden.webp`       | `TEXTURE_ASSETS.skyCloudsGolden`       |  `26 KB` | 黄金时刻上半球全景云穹顶                                                                  |
| `public/textures/sky_clouds_squall.webp`       | `TEXTURE_ASSETS.skyCloudsSquall`       |  `22 KB` | 阵雨阴云上半球全景云穹顶                                                                  |
| `public/textures/sky_clouds_dusk.webp`         | `TEXTURE_ASSETS.skyCloudsDusk`         | `3.3 KB` | 暮夜薄云上半球全景云穹顶（透出程序化星空）                                                |
| `public/textures/harbor_stone_albedo.webp`     | `TEXTURE_ASSETS.harborStoneAlbedo`     |  `74 KB` | 近岸港花岗岩防波堤反照率贴图                                                              |
| `public/textures/harbor_stone_normal.webp`     | `TEXTURE_ASSETS.harborStoneNormal`     |  `95 KB` | 近岸港花岗岩防波堤法线贴图                                                                |
| `public/textures/harbor_stone_roughness.webp`  | `TEXTURE_ASSETS.harborStoneRoughness`  |  `23 KB` | 近岸港花岗岩防波堤粗糙度贴图                                                              |
| `public/textures/harbor_timber_albedo.webp`    | `TEXTURE_ASSETS.harborTimberAlbedo`    |  `42 KB` | 近岸港风化柚木栈桥反照率贴图                                                              |
| `public/textures/harbor_timber_normal.webp`    | `TEXTURE_ASSETS.harborTimberNormal`    |  `44 KB` | 近岸港风化柚木栈桥法线贴图                                                                |
| `public/textures/harbor_timber_roughness.webp` | `TEXTURE_ASSETS.harborTimberRoughness` |  `14 KB` | 近岸港风化柚木栈桥粗糙度贴图                                                              |
| `public/textures/harbor_concrete_albedo.webp`  | `TEXTURE_ASSETS.harborConcreteAlbedo`  |  `48 KB` | 近岸港混凝土码头反照率贴图                                                                |
| `public/textures/harbor_concrete_normal.webp`  | `TEXTURE_ASSETS.harborConcreteNormal`  |  `31 KB` | 近岸港混凝土码头法线贴图                                                                  |
| `public/textures/lighthouse_tower_albedo.webp` | `TEXTURE_ASSETS.lighthouseTowerAlbedo` |  `55 KB` | 红白防波堤灯塔塔身反照率贴图                                                              |
| `public/textures/lighthouse_tower_normal.webp` | `TEXTURE_ASSETS.lighthouseTowerNormal` |  `45 KB` | 红白防波堤灯塔塔身法线贴图                                                                |

### 2.3 品牌、站点元数据与部署头配置（9 个）

| 路径                                 | 实测体积 | 说明                               |
| ------------------------------------ | -------: | ---------------------------------- |
| `public/favicon.svg`                 |  `580 B` | 品牌标志矢量源；其余图标由它栅格化 |
| `public/favicon.ico`                 | `3.9 KB` | 16 / 32 / 48 px 位图图标           |
| `public/apple-touch-icon.png`        | `8.9 KB` | 180 px iOS 主屏图标                |
| `public/icons/icon-192.png`          |  `11 KB` | Web App 图标                       |
| `public/icons/icon-512.png`          |  `42 KB` | Web App 图标                       |
| `public/icons/icon-maskable-512.png` |  `37 KB` | 可裁切图标，标志位于安全区内       |
| `public/site.webmanifest`            |  `600 B` | Web App 清单                       |
| `public/og-preview.jpg`              | `121 KB` | 1200×630 社交分享图（实拍合成）    |
| `public/_headers`                    |  `869 B` | Cloudflare Pages 分层缓存响应头    |

品牌标志的同一组路径出现在 `public/favicon.svg`、[`BrandMark.tsx`](../src/ui/components/BrandMark.tsx) 与 `index.html` 启动封面三处，改动时须一并更新。

---

## 3. 船模节点层级规范（1:1 对齐 `BOAT_NODE_NAMES`）

[`src/contracts/boat.ts`](../src/contracts/boat.ts) 定义了全部 **14 个**锁定节点名；[`src/scene/boat/GlbSailboatModel.tsx`](../src/scene/boat/GlbSailboatModel.tsx) 在加载时通过 `requireNode` / `requireMesh` 严格校验 `.glb` 节点，缺失或改名将自动回退至懒加载的 [`ProceduralSailboatModel.tsx`](../src/scene/boat/ProceduralSailboatModel.tsx)。

```text
BoatRoot                       [ArticulatedRig 装配] position=(x,y,z), rotation=Euler(+pitch,-heading,-roll,'YXZ')
├─ HullSlot                    [ArticulatedRig 插槽] 承载静态船壳与驾驶舱
│  ├─ HullMesh                 [GLB 必含 Mesh] 船壳、甲板与静态五金本体（多材质）
│  ├─ DeckAndFittings          [程序化回退专用节点] GLB 中甲板合入 HullMesh，舵轮与仪表由 CockpitHelmWheel 注入
│  └─ KeelMesh                 [GLB 必含 Mesh] 完整水下龙骨
├─ RudderPivot                 [GLB 必含 Pivot，轴心在舵轴] rotation.y = +rudderAngleRad
│  └─ RudderBladeMesh          [GLB 必含 Mesh] 水下舵叶
└─ MastGroup                   [GLB 必含 Pivot，轴心在桅脚]
   ├─ MastMesh                 [GLB 必含 Mesh] 桅杆与静态索具（尾旗/Windex/缭绳由代码生成）
   ├─ BoomPivot                [GLB 必含 Pivot，轴心在桅杆与横桁交点] rotation.y = +mainSailAngleRad
   │  ├─ BoomMesh              [GLB 必含 Mesh] 横桁
   │  └─ MainSailMesh          [ArticulatedRig 动态 Shader] 主帆 + 3 对尾流飘带
   └─ ForestayPivot            [GLB 必含 Pivot，前支索船首锚点] rotation.y = +jibSailAngleRad
      └─ JibSailMesh           [ArticulatedRig 动态 Shader] 沿前支索倾角对齐的前帆 + 3 对前缘飘带
```

### 三船型船模与挂点

每种船型有独立船壳，按真实米制建模，不再缩放共用。吃水、船长与 `src/domain/vessels.ts` 的物理尺度一致：

| 船型          | 文件              |   三角形 | 物理尺度（LOA / 吃水） |
| ------------- | ----------------- | -------: | ---------------------- |
| `trainer-7m`  | `trainer-7m.glb`  | `36,918` | `7.0 m` / `1.45 m`     |
| `racer-11m`   | `racer-11m.glb`   | `46,310` | `11.0 m` / `2.10 m`    |
| `cruiser-13m` | `cruiser-13m.glb` | `50,310` | `13.0 m` / `2.25 m`    |

代码侧挂点（舵轮、灯具、尾旗、缭绳导缆、帆角、驾驶舱机位与水线轮廓）集中在 [`vesselVisuals.ts`](../src/scene/boat/vesselVisuals.ts) 的 `VESSEL_VISUALS`，与 [`scripts/blender/build_vessels.py`](../scripts/blender/build_vessels.py) 的型线参数对应；改动型线时须同步两处。`vesselModels.test.ts` 会读取真实 `.glb` 核对节点、父子关系、尺寸与预算。

---

## 4. 赛场与航道 3D 资产规范（`markAssets.ts` 分流）

[`src/scene/effects/markAssets.ts`](../src/scene/effects/markAssets.ts) 按 `CourseMarkRole` 统一路由 3 套航标 `.glb`（由 `CourseMarks.tsx` 与 `TetheredBuoyBody.tsx` 共享的 `CourseMarkVisual.tsx` 渲染）：

| 资产文件                           | 路由角色 (`CourseMarkRole`)        | 实测几何与动力学规格                                                                                                                                                                                       |
| ---------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public/models/committee-boat.glb` | `start-committee`                  | `116 KB` / `8,044 tris`；`LOA = 9.00m`（`z ∈ [-4.50, +4.50]`）、船壳宽 `2.90m`（含护舷 `3.20m`）、吃水 `0.655m`、桅旗高 `4.69m`；匹配长方体船壳碰撞与 `0.35` 波倾阻尼（`COMMITTEE_BOAT_WAVE_TILT_FOLLOW`） |
| `public/models/race-mark.glb`      | `windward` / `wing` / `leeward`    | `25 KB` / `2,636 tris`；柱体直径 `≈ 1.40m`（含回收提手 `1.47m`）、水上高 `2.80m`、水下裙边深 `0.45m`；国际橙 PVC + 白反光环带；波倾阻尼 `0.8`（`BUOY_WAVE_TILT_FOLLOW`）                                   |
| `public/models/buoy.glb`           | `channel` / `start-pin` / `custom` | `19 KB` / `2,096 tris`；钢制港口航道浮标，水线对齐 `y = 0`；波倾阻尼 `0.8`                                                                                                                                 |

---

## 5. Blender 导出与合库验收清单（全部 `.glb` 必守）

1. **坐标系与比例**：右手系米制（`1 unit = 1 m`），Apply All Transforms（缩放严格为 `(1, 1, 1)`），船首/正前朝 `-Z`，右舷朝 `+X`，垂直向上 `+Y`，静水水线严格对齐 `y = 0`。
2. **仅限无损级 Meshopt 压缩**：Blender 导出未压缩 `.glb`，再运行 `scripts/compress-models.sh <raw-dir>`（`@gltf-transform/cli`）。位置、UV、顶点色 16 位，法线 12 位；**不减面、不改贴图**。解码器随 three.js 打包，`useGLTF(url, false, true)` 不访问外部 CDN。**禁用 Draco**。
3. **材质与贴图**：单材质或按部件拆分金属/粗糙度 PBR（`baseColor` / `normal` / `roughness` / `metalness`），嵌入 `<= 1K` WebP/JPEG 纹理。
4. **帆船专属红线**：严禁内置帆布与活动缭绳；必须包含完整水下龙骨与舵叶；严格按 §3 命名 9 个 GLB 必含节点并将枢轴原点校准至真实转轴。
5. **体积与面数预算**：主船模 `20k–55k tris`、`<= 1 MB`；起航裁判艇 `<= 15k tris`、`<= 1 MB`；浮标与充气绕标 `< 5k tris`、`<= 300 KB`。
6. **船型再生成**：`blender -b --factory-startup -P scripts/blender/build_vessels.py -- <out-dir> [vessel…]`，随后按第 2 条压缩。
7. **合库验收**：更新 [`src/scene/assets.ts`](../src/scene/assets.ts) 与本文清单，并运行 `pnpm check && pnpm build` 及实机 4 天气目视检查（无穿水、无控制台 404、转轴方向与 `docs/architecture.md` §4.3 一致）。
