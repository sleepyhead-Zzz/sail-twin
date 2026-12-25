import type {
  CollisionKind,
  CourseMarkSpec,
  CoursePresetId,
  CourseSpec,
  HarborObstacleSpec,
} from "./course";
import type { SpeedUnit, VesselProfileId } from "./simulation";
import type { TelemetryDatasetMeta } from "./telemetry";
import type { MissionDifficulty, MissionGrade, MissionId, PenaltyKind } from "./training";

export type AppLocale = "zh-CN" | "en";

export function normalizeLocale(locale?: string | null): AppLocale {
  return locale?.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

export type BuiltInCourseId =
  | "open-water-default"
  | "course-windward-leeward"
  | "course-triangle-regatta"
  | "course-nearshore-harbor";

export type BuiltInMarkId =
  | "mark-windward"
  | "mark-wing"
  | "wl-start-port"
  | "wl-start-stbd"
  | "wl-windward"
  | "wl-leeward"
  | "tri-start-port"
  | "tri-start-stbd"
  | "tri-windward"
  | "tri-wing"
  | "tri-leeward"
  | "harbor-outer-mark"
  | "harbor-channel-port"
  | "harbor-channel-stbd"
  | "harbor-basin-mark";

export type BuiltInObstacleId =
  | "bw-west"
  | "bw-east"
  | "bw-west-arm"
  | "bw-east-arm"
  | "dock-main"
  | "dock-finger-west"
  | "dock-finger-east"
  | "post-entrance-port"
  | "post-entrance-stbd";

export type BuiltInDatasetKey =
  | "builtin"
  | "demo-rival-2027"
  | "coach-tack-drill"
  | "coach-gybe-trim"
  | "coach-windward-leeward"
  | "coach-heavy-weather"
  | "coach-harbor-approach";

export type MissionObjectiveKey =
  | "completeTacks"
  | "completeGybes"
  | "maintainPace"
  | "crossStartGate"
  | "roundWindward"
  | "roundLeeward"
  | "crossFinishGate"
  | "heavyWeatherControl"
  | "enterHarborChannel"
  | "roundBasinMark"
  | "approachBerthGate";

export type ScorecardDimensionKey =
  | "courseCompletion"
  | "polarEfficiency"
  | "vmgTactics"
  | "safetyTrim"
  | "maneuverQuality";

export interface SharedAutoNamePrefixes {
  readonly recorded: string;
  readonly live: string;
}

export interface SharedUnitLabels {
  readonly speed: Readonly<Record<SpeedUnit, string>>;
  readonly distanceNm: string;
  readonly distanceM: string;
  readonly seconds: string;
  readonly frames: string;
  readonly magSuffix: string;
  readonly cardinals: {
    readonly N: string;
    readonly E: string;
    readonly S: string;
    readonly W: string;
  };
  readonly colon: string;
}

export interface SharedReportStrings {
  readonly titlePrefix: string;
  readonly subtitle: string;
  readonly completed: string;
  readonly incomplete: string;
  readonly baseScore: string;
  readonly penaltiesDeducted: string;
  readonly vessel: string;
  readonly course: string;
  readonly track: string;
  readonly completedAt: string;
  readonly kpiSection: string;
  readonly duration: string;
  readonly distance: string;
  readonly meanSog: string;
  readonly maxSog: string;
  readonly meanPolar: string;
  readonly polarCoverage: string;
  readonly maxHeel: string;
  readonly maneuversCount: string;
  readonly dimensionsSection: string;
  readonly objectivesSection: string;
  readonly trackSection: string;
  readonly polarSection: string;
  readonly maneuversSection: string;
  readonly penaltiesSection: string;
  readonly noTrackData: string;
  readonly noPolarData: string;
  readonly noManeuvers: string;
  readonly noPenalties: string;
  readonly colTime: string;
  readonly colKind: string;
  readonly colTransition: string;
  readonly colPreSpeed: string;
  readonly colMinSpeed: string;
  readonly colLoss: string;
  readonly colRecovery: string;
  readonly colTarget: string;
  readonly colPoints: string;
  readonly tack: string;
  readonly gybe: string;
  readonly port: string;
  readonly starboard: string;
  readonly pending: string;
  readonly pass: string;
  readonly miss: string;
  readonly required: string;
  readonly optional: string;
  readonly footerNote: string;
  readonly boundaryTargetTemplate: string;
  readonly noGoTargetLabel: string;
  readonly twsLabel: string;
}

export const SHARED_VESSEL_LABELS: Readonly<
  Record<AppLocale, Readonly<Record<VesselProfileId, string>>>
> = {
  en: {
    "trainer-7m": "7m Training Keelboat",
    "racer-11m": "11m Racing Keelboat",
    "cruiser-13m": "13m Offshore Cruiser",
  },
  "zh-CN": {
    "trainer-7m": "7m 龙骨训练艇",
    "racer-11m": "11m 龙骨赛船",
    "cruiser-13m": "13m 远航巡航艇",
  },
};

export const SHARED_COURSE_PRESET_NAMES: Readonly<
  Record<AppLocale, Readonly<Record<CoursePresetId, string>>>
> = {
  en: {
    "windward-leeward": "Windward-Leeward",
    "triangle-regatta": "Olympic Triangle",
    "nearshore-harbor": "Nearshore Harbor",
    custom: "Custom Course",
  },
  "zh-CN": {
    "windward-leeward": "上下风赛道",
    "triangle-regatta": "三角绕标赛场",
    "nearshore-harbor": "近岸防波堤训练港",
    custom: "自定义赛道",
  },
};

const BUILTIN_COURSE_DEFAULT_NAMES: Readonly<Record<BuiltInCourseId, string>> = {
  "open-water-default": "Open Water Course",
  "course-windward-leeward": "Windward-Leeward Course",
  "course-triangle-regatta": "Olympic Triangle Regatta",
  "course-nearshore-harbor": "Nearshore Training Harbor",
};

export const SHARED_COURSE_NAMES: Readonly<
  Record<AppLocale, Readonly<Record<BuiltInCourseId, string>>>
> = {
  en: {
    "open-water-default": "Open Water",
    "course-windward-leeward": "Windward-Leeward",
    "course-triangle-regatta": "Olympic Triangle",
    "course-nearshore-harbor": "Nearshore Harbor",
  },
  "zh-CN": {
    "open-water-default": "开阔海域",
    "course-windward-leeward": "上下风赛道",
    "course-triangle-regatta": "三角绕标赛场",
    "course-nearshore-harbor": "近岸防波堤训练港",
  },
};

export const SHARED_MARK_LABELS: Readonly<
  Record<AppLocale, Readonly<Record<BuiltInMarkId, string>>>
> = {
  en: {
    "mark-windward": "Windward Mark",
    "mark-wing": "Wing Mark",
    "wl-start-port": "Start Pin",
    "wl-start-stbd": "Committee Buoy",
    "wl-windward": "Windward Mark",
    "wl-leeward": "Leeward Mark",
    "tri-start-port": "Start Pin",
    "tri-start-stbd": "Committee Buoy",
    "tri-windward": "Windward Mark",
    "tri-wing": "Wing Mark",
    "tri-leeward": "Leeward Mark",
    "harbor-outer-mark": "Fairway Mark",
    "harbor-channel-port": "Port Channel Buoy",
    "harbor-channel-stbd": "Starboard Channel Buoy",
    "harbor-basin-mark": "Basin Turning Mark",
  },
  "zh-CN": {
    "mark-windward": "上风标",
    "mark-wing": "侧风标",
    "wl-start-port": "起航左标",
    "wl-start-stbd": "起航裁判标",
    "wl-windward": "上风标",
    "wl-leeward": "下风标",
    "tri-start-port": "起航左标",
    "tri-start-stbd": "起航裁判标",
    "tri-windward": "上风标",
    "tri-wing": "侧风标",
    "tri-leeward": "下风标",
    "harbor-outer-mark": "外航道标",
    "harbor-channel-port": "左舷航道浮标",
    "harbor-channel-stbd": "右舷航道浮标",
    "harbor-basin-mark": "港池转向标",
  },
};

export const SHARED_OBSTACLE_LABELS: Readonly<
  Record<AppLocale, Readonly<Record<BuiltInObstacleId, string>>>
> = {
  en: {
    "bw-west": "West Breakwater",
    "bw-east": "East Breakwater",
    "bw-west-arm": "West Basin Wall",
    "bw-east-arm": "East Basin Wall",
    "dock-main": "Main Marina Pier",
    "dock-finger-west": "West Finger Jetty",
    "dock-finger-east": "East Finger Jetty",
    "post-entrance-port": "East Entrance Beacon",
    "post-entrance-stbd": "West Entrance Beacon",
  },
  "zh-CN": {
    "bw-west": "西防波堤",
    "bw-east": "东防波堤",
    "bw-west-arm": "西港池护岸",
    "bw-east-arm": "东港池护岸",
    "dock-main": "主游艇码头",
    "dock-finger-west": "西指形栈桥",
    "dock-finger-east": "东指形栈桥",
    "post-entrance-port": "东口门航标灯桩",
    "post-entrance-stbd": "西口门航标灯桩",
  },
};

export const SHARED_DATASET_LABELS: Readonly<
  Record<AppLocale, Readonly<Record<BuiltInDatasetKey, string>>>
> = {
  en: {
    builtin: "Tack, beam reach and mark rounding",
    "demo-rival-2027": "Rival Yacht — Tactical Line",
    "coach-tack-drill": "Coach Reference — Upwind Tacking Drill",
    "coach-gybe-trim": "Coach Reference — Downwind Gybe & Trim",
    "coach-windward-leeward": "Coach Reference — Windward-Leeward Course",
    "coach-heavy-weather": "Coach Reference — Heavy Weather Control",
    "coach-harbor-approach": "Coach Reference — Harbor Approach",
  },
  "zh-CN": {
    builtin: "迎风换舷、横风加速与绕标",
    "demo-rival-2027": "对手船 — 战术对照航线",
    "coach-tack-drill": "教练参考 — 迎风抢风换舷专练",
    "coach-gybe-trim": "教练参考 — 顺风换舷与控帆配平",
    "coach-windward-leeward": "教练参考 — 上下风绕标赛考核",
    "coach-heavy-weather": "教练参考 — 大风强浪防压倒控船",
    "coach-harbor-approach": "教练参考 — 近岸防波堤出港/进港避碰",
  },
};

export const SHARED_AUTO_NAME_PREFIXES: Readonly<Record<AppLocale, SharedAutoNamePrefixes>> = {
  en: {
    recorded: "Recorded simulation",
    live: "Live stream",
  },
  "zh-CN": {
    recorded: "仿真录制",
    live: "实时流",
  },
};

export const SHARED_MISSION_TITLES: Readonly<
  Record<AppLocale, Readonly<Record<MissionId, string>>>
> = {
  en: {
    "tack-drill": "Upwind Tack Drill",
    "gybe-trim": "Downwind Gybe & Trim",
    "windward-leeward": "Windward-Leeward Race",
    "heavy-weather": "Heavy Weather Control",
    "harbor-approach": "Nearshore Harbor Approach",
  },
  "zh-CN": {
    "tack-drill": "迎风抢风换舷专练",
    "gybe-trim": "顺风换舷与控帆配平",
    "windward-leeward": "上下风绕标赛考核",
    "heavy-weather": "大风强浪防压倒控船",
    "harbor-approach": "近岸防波堤出港/进港避碰",
  },
};

export const SHARED_MISSION_DESCS: Readonly<
  Record<AppLocale, Readonly<Record<MissionId, string>>>
> = {
  en: {
    "tack-drill": "Execute 2 crisp close-hauled tacks in moderate breeze with minimal speed loss.",
    "gybe-trim": "Sail broad reach and execute 2 controlled downwind gybes with active trim.",
    "windward-leeward": "Cross start gate, round windward and leeward marks to port, and finish.",
    "heavy-weather": "Hold safe heel and avoid knockdown through 16.5 m/s gale gusts for 90s.",
    "harbor-approach": "Enter the breakwater channel, round the basin mark, and exit safely.",
  },
  "zh-CN": {
    "tack-drill": "在中风海域完成 2 次干脆的迎风换舷，尽量减少掉速。",
    "gybe-trim": "保持顺风侧航并完成 2 次受控顺风换舷与控帆配平。",
    "windward-leeward": "穿越起航门，左舷绕过上风标与下风标后冲过终点门。",
    "heavy-weather": "在 16.5 m/s 大风大浪中稳定控船 90 秒，防止过度横倾压倒。",
    "harbor-approach": "安全穿越防波堤航道，绕过港池转向标后平稳驶出终点门。",
  },
};

export const SHARED_MISSION_DIFFICULTY: Readonly<
  Record<AppLocale, Readonly<Record<MissionDifficulty, string>>>
> = {
  en: {
    beginner: "Beginner",
    intermediate: "Intermediate",
    advanced: "Advanced",
  },
  "zh-CN": {
    beginner: "基础",
    intermediate: "进阶",
    advanced: "高级",
  },
};

export const SHARED_OBJECTIVE_LABELS: Readonly<
  Record<AppLocale, Readonly<Record<MissionObjectiveKey, string>>>
> = {
  en: {
    completeTacks: "Complete upwind tacks",
    completeGybes: "Complete downwind gybes",
    maintainPace: "Maintain target %Polar pace",
    crossStartGate: "Cross start gate",
    roundWindward: "Round windward mark (port)",
    roundLeeward: "Round leeward mark (port)",
    crossFinishGate: "Cross finish gate",
    heavyWeatherControl: "Hold controlled sailing in heavy sea",
    enterHarborChannel: "Enter breakwater channel gate",
    roundBasinMark: "Round harbor basin mark (starboard)",
    approachBerthGate: "Clear harbor finish gate",
  },
  "zh-CN": {
    completeTacks: "完成迎风换舷",
    completeGybes: "完成顺风换舷",
    maintainPace: "保持目标 Polar 效率",
    crossStartGate: "穿越起航门",
    roundWindward: "左舷绕过上风标",
    roundLeeward: "左舷绕过下风标",
    crossFinishGate: "穿越终点门",
    heavyWeatherControl: "大风浪稳定控船达标",
    enterHarborChannel: "穿越防波堤进港门",
    roundBasinMark: "右舷绕过港池转向标",
    approachBerthGate: "安全通过出港终点门",
  },
};

export const SHARED_DIMENSION_LABELS: Readonly<
  Record<AppLocale, Readonly<Record<ScorecardDimensionKey, string>>>
> = {
  en: {
    courseCompletion: "Course Completion",
    polarEfficiency: "Polar Efficiency",
    vmgTactics: "VMG & Pacing",
    safetyTrim: "Safety & Heel Control",
    maneuverQuality: "Maneuver Quality",
  },
  "zh-CN": {
    courseCompletion: "航线绕标完成率",
    polarEfficiency: "Polar 极速效率",
    vmgTactics: "VMG 与节奏控制",
    safetyTrim: "安全横倾与控帆",
    maneuverQuality: "换舷质量",
  },
};

export const SHARED_PENALTY_LABELS: Readonly<
  Record<AppLocale, Readonly<Record<PenaltyKind, string>>>
> = {
  en: {
    buoy: "Buoy contact",
    dock: "Pier / dock impact",
    breakwater: "Breakwater impact",
    boundary: "Course boundary breach",
    "irons-stall": "In-irons stall (>8s)",
  },
  "zh-CN": {
    buoy: "触碰浮标",
    dock: "撞击码头/栈桥",
    breakwater: "撞击防波堤",
    boundary: "驶出安全边界",
    "irons-stall": "禁风区停船（>8 秒）",
  },
};

export const SHARED_COLLISION_KIND_LABELS: Readonly<
  Record<AppLocale, Readonly<Record<CollisionKind, string>>>
> = {
  en: {
    buoy: "Buoy contact",
    dock: "Dock contact",
    breakwater: "Breakwater contact",
    boundary: "Boundary contact",
  },
  "zh-CN": {
    buoy: "触碰浮标",
    dock: "触碰码头",
    breakwater: "触碰防波堤",
    boundary: "触碰边界",
  },
};

export const SHARED_GRADE_LABELS: Readonly<
  Record<AppLocale, Readonly<Record<MissionGrade, string>>>
> = {
  en: {
    S: "S",
    A: "A",
    B: "B",
    C: "C",
    D: "D",
    Incomplete: "Incomplete",
  },
  "zh-CN": {
    S: "S",
    A: "A",
    B: "B",
    C: "C",
    D: "D",
    Incomplete: "未完赛",
  },
};

export const SHARED_UNIT_LABELS: Readonly<Record<AppLocale, SharedUnitLabels>> = {
  en: {
    speed: {
      knots: "kn",
      mps: "m/s",
      kmh: "km/h",
    },
    distanceNm: "nm",
    distanceM: "m",
    seconds: "s",
    frames: "frames",
    magSuffix: "°M",
    cardinals: {
      N: "N",
      E: "E",
      S: "S",
      W: "W",
    },
    colon: ": ",
  },
  "zh-CN": {
    speed: {
      knots: "节",
      mps: "m/s",
      kmh: "km/h",
    },
    distanceNm: "海里",
    distanceM: "米",
    seconds: "秒",
    frames: "帧",
    magSuffix: "°磁",
    cardinals: {
      N: "北",
      E: "东",
      S: "南",
      W: "西",
    },
    colon: "：",
  },
};

export const SHARED_REPORT_STRINGS: Readonly<Record<AppLocale, SharedReportStrings>> = {
  en: {
    titlePrefix: "vela-sim Training Assessment Report",
    subtitle: "Offline Printable Sailing Digital Twin Debrief",
    completed: "Completed",
    incomplete: "Incomplete",
    baseScore: "Base Score",
    penaltiesDeducted: "Penalties",
    vessel: "Vessel",
    course: "Course",
    track: "Track",
    completedAt: "Completed (UTC)",
    kpiSection: "Voyage & Performance Summary",
    duration: "Duration",
    distance: "Distance",
    meanSog: "Mean SOG",
    maxSog: "Max SOG",
    meanPolar: "Mean %Polar",
    polarCoverage: "Valid Polar Coverage",
    maxHeel: "Max |Heel|",
    maneuversCount: "Tacks / Gybes",
    dimensionsSection: "Score Breakdown",
    objectivesSection: "Mission Objectives",
    trackSection: "2D Track & Course Overlay",
    polarSection: "Polar Performance Envelope",
    maneuversSection: "Maneuver Events (Tacks & Gybes)",
    penaltiesSection: "Penalty Events",
    noTrackData: "No track samples recorded.",
    noPolarData: "Insufficient wind/track data for polar plot.",
    noManeuvers: "No tack or gybe maneuvers detected.",
    noPenalties: "No penalties recorded — clean run.",
    colTime: "Time",
    colKind: "Type",
    colTransition: "Transition",
    colPreSpeed: "Pre SOG",
    colMinSpeed: "Min SOG",
    colLoss: "Speed Loss",
    colRecovery: "Recovery",
    colTarget: "Target",
    colPoints: "Deduction",
    tack: "Tack",
    gybe: "Gybe",
    port: "Port",
    starboard: "Starboard",
    pending: "Pending",
    pass: "PASS",
    miss: "MISS",
    required: "Required",
    optional: "Bonus",
    footerNote: "Generated offline by vela-sim — zero external assets required.",
    boundaryTargetTemplate: "{{course}} boundary",
    noGoTargetLabel: "No-Go Zone",
    twsLabel: "TWS",
  },
  "zh-CN": {
    titlePrefix: "vela-sim 航海实训考核复盘报告",
    subtitle: "离线可打印帆船数字孪生评估单",
    completed: "已完成",
    incomplete: "未完赛",
    baseScore: "基础分",
    penaltiesDeducted: "总扣分",
    vessel: "船型",
    course: "赛道",
    track: "航迹",
    completedAt: "完成时间 (UTC)",
    kpiSection: "航次与性能核心指标",
    duration: "用时",
    distance: "航程",
    meanSog: "平均航速",
    maxSog: "最高航速",
    meanPolar: "平均 %Polar",
    polarCoverage: "有效极速样本率",
    maxHeel: "最大横倾",
    maneuversCount: "迎风/顺风换舷",
    dimensionsSection: "分项评分拆解",
    objectivesSection: "考核任务目标",
    trackSection: "二维航迹与赛道叠加图",
    polarSection: "Polar 极速性能包络图",
    maneuversSection: "换舷事件明细",
    penaltiesSection: "违规与碰撞扣分记录",
    noTrackData: "无可用航迹采样数据。",
    noPolarData: "风速或航迹样本不足，无法绘制极速包络。",
    noManeuvers: "未检测到迎风或顺风换舷事件。",
    noPenalties: "全程零违规、零碰撞扣分。",
    colTime: "时刻",
    colKind: "类型",
    colTransition: "受风切换",
    colPreSpeed: "换前航速",
    colMinSpeed: "最低航速",
    colLoss: "速度损失",
    colRecovery: "恢复耗时",
    colTarget: "目标对象",
    colPoints: "扣分",
    tack: "迎风换舷",
    gybe: "顺风换舷",
    port: "左舷",
    starboard: "右舷",
    pending: "未恢复",
    pass: "达标",
    miss: "未达标",
    required: "必选",
    optional: "附加",
    footerNote: "由 vela-sim 离线生成 —— 无需任何外部网络资源即可打印或存档。",
    boundaryTargetTemplate: "{{course}}安全边界",
    noGoTargetLabel: "禁风区",
    twsLabel: "真风速",
  },
};

function isBuiltInCourseId(id: string): id is BuiltInCourseId {
  return Object.prototype.hasOwnProperty.call(SHARED_COURSE_NAMES.en, id);
}

function isCoursePresetId(id: string): id is CoursePresetId {
  return Object.prototype.hasOwnProperty.call(SHARED_COURSE_PRESET_NAMES.en, id);
}

function isBuiltInMarkId(id: string): id is BuiltInMarkId {
  return Object.prototype.hasOwnProperty.call(SHARED_MARK_LABELS.en, id);
}

function isBuiltInObstacleId(id: string): id is BuiltInObstacleId {
  return Object.prototype.hasOwnProperty.call(SHARED_OBSTACLE_LABELS.en, id);
}

function isBuiltInDatasetKey(id: string): id is BuiltInDatasetKey {
  return Object.prototype.hasOwnProperty.call(SHARED_DATASET_LABELS.en, id);
}

export function resolveVesselName(id: VesselProfileId, locale?: string): string {
  return SHARED_VESSEL_LABELS[normalizeLocale(locale)][id];
}

export function resolveCourseNameById(
  courseId: string,
  locale?: string,
  fallback?: string,
): string {
  const loc = normalizeLocale(locale);
  if (isBuiltInCourseId(courseId)) return SHARED_COURSE_NAMES[loc][courseId];
  if (isCoursePresetId(courseId)) return SHARED_COURSE_PRESET_NAMES[loc][courseId];
  return fallback ?? courseId;
}

export function resolveCourseName(
  course: Pick<CourseSpec, "id" | "name">,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);
  if (isBuiltInCourseId(course.id)) {
    if (
      !course.name ||
      course.name === BUILTIN_COURSE_DEFAULT_NAMES[course.id] ||
      course.name === SHARED_COURSE_NAMES.en[course.id] ||
      course.name === SHARED_COURSE_NAMES["zh-CN"][course.id]
    ) {
      return SHARED_COURSE_NAMES[loc][course.id];
    }
    return course.name;
  }
  return course.name || course.id;
}

export function resolveMarkLabel(
  mark: Pick<CourseMarkSpec, "id" | "label">,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);
  if (isBuiltInMarkId(mark.id)) {
    if (
      !mark.label ||
      mark.label === SHARED_MARK_LABELS.en[mark.id] ||
      mark.label === SHARED_MARK_LABELS["zh-CN"][mark.id]
    ) {
      return SHARED_MARK_LABELS[loc][mark.id];
    }
    return mark.label;
  }
  return mark.label || mark.id;
}

export function resolveObstacleLabel(
  obstacle: Pick<HarborObstacleSpec, "id" | "label">,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);
  if (isBuiltInObstacleId(obstacle.id)) {
    if (
      !obstacle.label ||
      obstacle.label === SHARED_OBSTACLE_LABELS.en[obstacle.id] ||
      obstacle.label === SHARED_OBSTACLE_LABELS["zh-CN"][obstacle.id]
    ) {
      return SHARED_OBSTACLE_LABELS[loc][obstacle.id];
    }
    return obstacle.label;
  }
  return obstacle.label || obstacle.id;
}

export function resolveCollisionTargetLabel(
  kind: PenaltyKind,
  targetId: string,
  course: Pick<CourseSpec, "id" | "name" | "marks" | "obstacles"> | null | undefined,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);

  if (kind === "irons-stall" || targetId === "irons") {
    return SHARED_REPORT_STRINGS[loc].noGoTargetLabel;
  }

  if (kind === "boundary") {
    let courseName: string;
    if (course && (!targetId || course.id === targetId)) {
      courseName = resolveCourseName(course, loc);
    } else if (isBuiltInCourseId(targetId)) {
      courseName = SHARED_COURSE_NAMES[loc][targetId];
    } else if (isCoursePresetId(targetId)) {
      courseName = SHARED_COURSE_PRESET_NAMES[loc][targetId];
    } else if (course) {
      courseName = resolveCourseName(course, loc);
    } else if (targetId) {
      courseName = targetId;
    } else {
      courseName = SHARED_REPORT_STRINGS[loc].course;
    }
    return SHARED_REPORT_STRINGS[loc].boundaryTargetTemplate.replace(
      "{{course}}",
      () => courseName,
    );
  }

  if (kind === "buoy") {
    const mark = course?.marks.find((m) => m.id === targetId);
    if (mark) return resolveMarkLabel(mark, loc);
    if (isBuiltInMarkId(targetId)) return SHARED_MARK_LABELS[loc][targetId];
    return targetId;
  }

  const obstacle = course?.obstacles.find((o) => o.id === targetId);
  if (obstacle) return resolveObstacleLabel(obstacle, loc);
  if (isBuiltInObstacleId(targetId)) return SHARED_OBSTACLE_LABELS[loc][targetId];
  return targetId;
}

export function resolveDatasetDisplayName(
  meta: Pick<TelemetryDatasetMeta, "id" | "name" | "source" | "autoName">,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);

  if (meta.source === "builtin") {
    if (meta.id.startsWith("builtin")) {
      return SHARED_DATASET_LABELS[loc].builtin;
    }
    if (meta.id.startsWith("demo-rival-")) {
      return SHARED_DATASET_LABELS[loc]["demo-rival-2027"];
    }
    if (isBuiltInDatasetKey(meta.id)) {
      return SHARED_DATASET_LABELS[loc][meta.id];
    }
  }

  if (meta.autoName) {
    switch (meta.autoName.kind) {
      case "recorded":
        return `${SHARED_AUTO_NAME_PREFIXES[loc].recorded} ${meta.autoName.stamp}`;
      case "live":
        return `${SHARED_AUTO_NAME_PREFIXES[loc].live} ${meta.autoName.stamp}`;
      case "mission":
        return `${SHARED_MISSION_TITLES[loc][meta.autoName.missionId]} ${meta.autoName.stamp}`;
    }
  }

  return meta.name;
}

export function resolveGradeLabel(grade: MissionGrade, locale?: string): string {
  return SHARED_GRADE_LABELS[normalizeLocale(locale)][grade];
}
