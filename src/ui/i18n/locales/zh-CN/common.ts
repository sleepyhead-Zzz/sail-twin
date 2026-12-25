import { SHARED_COLLISION_KIND_LABELS, SHARED_VESSEL_LABELS } from "../../sharedLabels";
import type { DeepStringDictionary } from "../en";
import type { enCommon } from "../en/common";

export const zhCommon: DeepStringDictionary<typeof enCommon> = {
  app: {
    title: "vela-sim — 帆船数字孪生",
  },
  common: {
    colon: "：",
    chunkLoadFailed: "面板加载失败",
    retry: "重试",
  },
  mode: {
    label: "模式",
    replay: "回放",
    simulation: "仿真",
    training: "实训",
    live: "实时",
  },
  physics: {
    loading: "正在加载物理引擎…",
    error: "物理引擎加载失败",
    returnToReplay: "返回回放",
  },
  source: {
    builtin: "内置",
    recorded: "录制",
    "imported-csv": "CSV",
    "imported-json": "JSON",
    "imported-nmea": "NMEA",
    "imported-gpx": "GPX",
    none: "无航迹",
    switchTrack: "切换当前航迹",
  },
  vessel: SHARED_VESSEL_LABELS["zh-CN"],
  collisionKind: SHARED_COLLISION_KIND_LABELS["zh-CN"],
  side: {
    port: "左舷",
    starboard: "右舷",
    center: "水平",
    portShort: "左",
    starboardShort: "右",
  },
  weather: {
    midday: "正午",
    golden: "落日金光",
    squall: "阵雨",
    dusk: "暮夜",
  },
  tour: {
    badge: "30s 高光导览",
    prev: "上一幕",
    next: "下一幕",
    pause: "暂停",
    resume: "继续",
    exit: "退出接管 (Esc)",
    act1Title: "落日金光 · 3D 绕帆气流与真实力学剖析",
    act1Desc:
      "贴合帆面弧度的动态气流丝带与实时帆推力（青）、侧倾力（琥珀）、龙骨抗漂力（翡翠）矢量，直观揭秘帆船如何逆风破浪。",
    act2Title: "美洲杯级双船复盘与 Polar 极速分析",
    act2Desc:
      "3D 幽灵船、2D 战术海图、含禁风区标注的 Polar 极速图与多通道渐变曲线联动复盘，胜负差距一目了然。",
    act3Title: "实船 5 Hz 实时数字孪生数据接入",
    act3Desc:
      "离线模拟实船直通 Signal K / NMEA 0183 实时流管线，零外部硬件即可呈现 2D 海图动态标绘与实时入库。",
    act4Title: "风暴进港实训 · 旋转灯塔光束与暮色航行灯",
    act4Desc:
      "跟随教练幽灵船冒雨穿越花岗岩防波堤航道，随后无缝切入暮色星空，点亮红白海港灯塔旋转扫光束与国际标准航行灯。",
  },
  onboarding: {
    title: "欢迎登船 · Vela-Sim",
    subtitle: "浏览器原生 3D 帆船数字孪生，选择你的起航方式：",
    close: "关闭快速上手指南",
    tourTitle: "30s 沉浸展演（含声效）",
    tourDesc: "四幕高光自动导览，沉浸体验海风浪声与光影",
    simTitle: "亲自掌舵试航",
    simDesc: "切入实时物理仿真，开启 3D 气流丝带与禁风弧",
    exploreTitle: "自由探索回放",
    exploreDesc: "留驻落日金光航次，自由操控视角与数据回放",
    hintDesktop: "拖拽海面旋转视角 · 滚轮缩放距离",
    hintTouch: "单指拖拽旋转视角 · 双指缩放海面",
  },
  scene: {
    loading: "正在加载 3D 帆船模型…",
    unavailableTitle: "3D 视图不可用",
    unavailableBody:
      "场景无法启动，最常见的原因是 WebGL 2 未启用。请开启硬件加速，或使用新版 Chrome、Edge、Firefox 或 Safari 打开本页。遥测功能仍可使用。",
    contextLostTitle: "WebGL 图形上下文已中断",
    contextLostBody:
      "正在等待浏览器自动恢复 3D 视图。若长时间未恢复，可点击下方按钮重新初始化渲染器。",
    reload3d: "重新加载 3D 视图",
  },
};
