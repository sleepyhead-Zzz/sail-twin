import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createBuiltinTrackGenerator,
  createCoachReferenceTrack,
  createDemoComparisonTrack,
  exportScorecardHtml,
  type TelemetryWorkerErrorCode,
} from "@/adapters";
import {
  DEFAULT_COURSE_SPEC,
  TELEMETRY_FIELD_KEYS,
  createHarborObstacle,
  type CameraPreset,
  type CollisionKind,
  type DatasetAutoName,
  type DatasetSourceKind,
  type LiveStreamErrorCode,
  type MissionGrade,
  type MissionScorecard,
  type PenaltyKind,
  type SpeedUnit,
} from "@/contracts";
import {
  COURSE_PRESETS,
  MISSION_IDS,
  MISSION_SPECS,
  VESSEL_PROFILE_IDS,
  computeVoyageAnalytics,
  evaluateMissionRun,
  getCoursePreset,
  getMissionSpec,
  getVesselProfile,
} from "@/domain";
import { STORAGE_KEY, i18next, resolveInitialLocale, setAppLocale } from "../i18n";
import { en } from "../i18n/locales/en";
import { zhCN } from "../i18n/locales/zh-CN";
import { createReportLocalizer } from "../i18n/reportLocalizer";
import {
  SHARED_AUTO_NAME_PREFIXES,
  SHARED_COLLISION_KIND_LABELS,
  SHARED_COURSE_NAMES,
  SHARED_COURSE_PRESET_NAMES,
  SHARED_DATASET_LABELS,
  SHARED_DIMENSION_LABELS,
  SHARED_GRADE_LABELS,
  SHARED_MARK_LABELS,
  SHARED_MISSION_DESCS,
  SHARED_MISSION_DIFFICULTY,
  SHARED_MISSION_TITLES,
  SHARED_OBJECTIVE_LABELS,
  SHARED_OBSTACLE_LABELS,
  SHARED_PENALTY_LABELS,
  SHARED_REPORT_STRINGS,
  SHARED_UNIT_LABELS,
  SHARED_VESSEL_LABELS,
  resolveCollisionTargetLabel,
  resolveCourseName,
  resolveCourseNameById,
  resolveDatasetDisplayName,
  resolveGradeLabel,
  resolveMarkLabel,
  resolveObstacleLabel,
  resolveVesselName,
} from "../i18n/sharedLabels";

const NON_TEST_SRC_FILES = import.meta.glob<string>(
  [
    "../../**/*.{ts,tsx}",
    "!**/__tests__/**",
    "!**/*.test.{ts,tsx}",
    "!../i18n/locales/**",
    "!../i18n/sharedLabels.ts",
  ],
  { query: "?raw", import: "default", eager: true },
);

function flatten(dictionary: object, prefix = ""): Map<string, string> {
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries(dictionary)) {
    if (typeof value === "string") entries.set(prefix + key, value);
    else
      for (const [pathKey, text] of flatten(value, `${prefix}${key}.`)) entries.set(pathKey, text);
  }
  return entries;
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "new",
  "yield",
  "await",
  "else",
  "do",
  "export",
  "default",
]);
const REGEX_PRECEDING_PUNCT = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "=",
  "?",
  "!",
  "&",
  "|",
  "^",
  "~",
  "+",
  "-",
  "*",
  "%",
  "<",
  ">",
]);

type LexContext =
  | { readonly kind: "code" }
  | { readonly kind: "templateExpr"; braceDepth: number }
  | { readonly kind: "jsx"; readonly tagName: string }
  | { readonly kind: "jsxExpr"; braceDepth: number };

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$.-]/.test(ch);
}

/**
 * Strips TypeScript/TSX comments while accurately lexing regex literals (e.g. `/[/*]/`),
 * strings, template literals with `${...}` expressions, and JSX text vs `{/* ... *\/}`
 * comments, preserving exact line numbers.
 */
function stripComments(source: string, isTsx: boolean): string {
  const stack: LexContext[] = [{ kind: "code" }];
  let out = "";
  let i = 0;
  let canStartRegex = true;

  const top = () => stack[stack.length - 1]!;

  const scanString = (quote: "'" | '"') => {
    out += quote;
    i += 1;
    while (i < source.length) {
      const ch = source[i]!;
      out += ch;
      i += 1;
      if (ch === "\\" && i < source.length) {
        out += source[i]!;
        i += 1;
        continue;
      }
      if (ch === quote) break;
    }
    canStartRegex = false;
  };

  const scanTemplateChunk = () => {
    while (i < source.length) {
      const ch = source[i]!;
      if (ch === "\\" && i + 1 < source.length) {
        out += ch + source[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === "`") {
        out += ch;
        i += 1;
        canStartRegex = false;
        return;
      }
      if (ch === "$" && source[i + 1] === "{") {
        out += "${";
        i += 2;
        stack.push({ kind: "templateExpr", braceDepth: 0 });
        canStartRegex = true;
        return;
      }
      out += ch;
      i += 1;
    }
  };

  const scanRegexLiteral = () => {
    out += "/";
    i += 1;
    let inCharClass = false;
    while (i < source.length) {
      const ch = source[i]!;
      out += ch;
      i += 1;
      if (ch === "\\" && i < source.length) {
        out += source[i]!;
        i += 1;
        continue;
      }
      if (ch === "[") inCharClass = true;
      else if (ch === "]") inCharClass = false;
      else if (ch === "/" && !inCharClass) break;
      else if (ch === "\n") break;
    }
    while (i < source.length && /[a-z]/i.test(source[i]!)) {
      out += source[i]!;
      i += 1;
    }
    canStartRegex = false;
  };

  const tryScanJsxOpenTag = (): boolean => {
    if (source[i] !== "<") return false;
    // Fragment `<>`
    if (source[i + 1] === ">" && source.includes("</>")) {
      out += "<>";
      i += 2;
      stack.push({ kind: "jsx", tagName: "" });
      return true;
    }
    if (!source[i + 1] || !isIdentStart(source[i + 1]!)) return false;

    let j = i + 1;
    while (j < source.length && isIdentPart(source[j]!)) j += 1;
    const tagName = source.slice(i + 1, j);
    // Scan tag attributes until unquoted/unbraced `>` or `/>`.
    let braceDepth = 0;
    let quote: "'" | '"' | null = null;
    while (j < source.length) {
      const ch = source[j]!;
      if (quote) {
        if (ch === "\\") {
          j += 2;
          continue;
        }
        if (ch === quote) quote = null;
        j += 1;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        j += 1;
        continue;
      }
      if (ch === "{") {
        braceDepth += 1;
        j += 1;
        continue;
      }
      if (ch === "}") {
        if (braceDepth > 0) braceDepth -= 1;
        j += 1;
        continue;
      }
      if (braceDepth === 0 && ch === ">") {
        const selfClosing = source[j - 1] === "/";
        if (!selfClosing && !source.includes(`</${tagName}>`)) {
          return false;
        }
        // Emit the opening tag itself (preserving any strings/expressions inside it),
        // stripping any comments inside attribute expressions via normal scanning when needed.
        const tagText = source.slice(i, j + 1);
        out += tagText;
        i = j + 1;
        if (selfClosing) {
          canStartRegex = false;
        } else {
          stack.push({ kind: "jsx", tagName });
        }
        return true;
      }
      j += 1;
    }
    return false;
  };

  while (i < source.length) {
    const ctx = top();
    const ch = source[i]!;
    const next = source[i + 1];

    if (ctx.kind === "jsx") {
      if (ch === "{") {
        out += "{";
        i += 1;
        stack.push({ kind: "jsxExpr", braceDepth: 0 });
        canStartRegex = true;
        continue;
      }
      if (ch === "<" && next === "/") {
        const closeToken = `</${ctx.tagName}>`;
        if (source.startsWith(closeToken, i)) {
          out += closeToken;
          i += closeToken.length;
          stack.pop();
          canStartRegex = false;
          continue;
        }
      }
      if (ch === "<" && tryScanJsxOpenTag()) {
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }

    // Comments in code / templateExpr / jsxExpr contexts
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < source.length) {
        if (source[i] === "*" && source[i + 1] === "/") {
          i += 2;
          break;
        }
        if (source[i] === "\n") out += "\n";
        i += 1;
      }
      continue;
    }

    // Strings and templates
    if (ch === "'" || ch === '"') {
      scanString(ch);
      continue;
    }
    if (ch === "`") {
      out += "`";
      i += 1;
      scanTemplateChunk();
      continue;
    }

    // Regex literal when `/` appears in expression-start position
    if (ch === "/" && canStartRegex) {
      scanRegexLiteral();
      continue;
    }

    // Nested braces for templateExpr and jsxExpr
    if (ch === "{") {
      if (ctx.kind === "templateExpr" || ctx.kind === "jsxExpr") {
        ctx.braceDepth += 1;
      }
      out += "{";
      i += 1;
      canStartRegex = true;
      continue;
    }
    if (ch === "}") {
      if (ctx.kind === "templateExpr") {
        if (ctx.braceDepth === 0) {
          out += "}";
          i += 1;
          stack.pop();
          scanTemplateChunk();
          continue;
        }
        ctx.braceDepth -= 1;
      } else if (ctx.kind === "jsxExpr") {
        if (ctx.braceDepth === 0) {
          out += "}";
          i += 1;
          stack.pop();
          continue;
        }
        ctx.braceDepth -= 1;
      }
      out += "}";
      i += 1;
      canStartRegex = true;
      continue;
    }

    // JSX opening tag when in TSX expression-start position
    if (isTsx && ch === "<" && canStartRegex && tryScanJsxOpenTag()) {
      continue;
    }

    // Identifiers / keywords
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < source.length && /[A-Za-z0-9_$]/.test(source[j]!)) j += 1;
      const word = source.slice(i, j);
      out += word;
      i = j;
      canStartRegex = REGEX_PRECEDING_KEYWORDS.has(word);
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < source.length && /[0-9a-fA-FxXoObBn._]/.test(source[j]!)) j += 1;
      out += source.slice(i, j);
      i = j;
      canStartRegex = false;
      continue;
    }

    // Whitespace leaves canStartRegex unchanged
    if (/\s/.test(ch)) {
      out += ch;
      i += 1;
      continue;
    }

    // Punctuation / operators
    out += ch;
    i += 1;
    if (ch === ")" || ch === "]") {
      canStartRegex = false;
    } else if (REGEX_PRECEDING_PUNCT.has(ch)) {
      canStartRegex = true;
    }
  }

  return out;
}

const CJK_UNICODE_ESCAPE_RE =
  /\\u(?:4[eEfF][0-9a-fA-F]{2}|[5-9][0-9a-fA-F]{3})|\\u\{(?:4[eEfF][0-9a-fA-F]{2}|[5-9][0-9a-fA-F]{3})\}/;
const CJK_PUNCT_ESCAPE_RE = /\\u\{?(?:ff1a|ff0c|3002|ff01|ff1f)\}?/i;

function scanSourceForLeaks(displayPath: string, source: string): string[] {
  const stripped = stripComments(source, displayPath.endsWith(".tsx"));
  const lines = stripped.split("\n");
  const violations: string[] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!;
    const cjkMatch = line.match(/[\u4e00-\u9fff]+/);
    if (cjkMatch) {
      violations.push(`${displayPath}:${idx + 1}: raw CJK "${cjkMatch[0]}"`);
    }
    const cjkEscapeMatch = line.match(CJK_UNICODE_ESCAPE_RE);
    if (cjkEscapeMatch) {
      violations.push(`${displayPath}:${idx + 1}: CJK unicode escape "${cjkEscapeMatch[0]}"`);
    }
    const punctMatch = line.match(/[：，。！？]/);
    if (punctMatch) {
      violations.push(
        `${displayPath}:${idx + 1}: Chinese full-width punctuation "${punctMatch[0]}"`,
      );
    }
    const punctEscapeMatch = line.match(CJK_PUNCT_ESCAPE_RE);
    if (punctEscapeMatch) {
      violations.push(
        `${displayPath}:${idx + 1}: Chinese punctuation unicode escape "${punctEscapeMatch[0]}"`,
      );
    }
    const inlineLocaleMatch = line.match(/\bisZh\b|i18n\.language\.toLowerCase\(\)\.startsWith/);
    if (inlineLocaleMatch) {
      violations.push(`${displayPath}:${idx + 1}: inline locale branch "${inlineLocaleMatch[0]}"`);
    }
  }
  return violations;
}

const placeholders = (text: string) =>
  [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(([, name]) => name).toSorted();

const english = flatten(en);
const chinese = flatten(zhCN);

const ALL_MISSION_GRADES: readonly MissionGrade[] = ["S", "A", "B", "C", "D", "Incomplete"];
const ALL_LIVE_ERROR_CODES: readonly (LiveStreamErrorCode | "connection-closed-unknown")[] = [
  "url-required",
  "unsupported-scheme",
  "invalid-url",
  "ws-unavailable",
  "simulated-protocol-mismatch",
  "ws-construct-failed",
  "ws-close-failed",
  "transport-error",
  "connection-closed",
  "connection-closed-unknown",
];
const ALL_WORKER_ERROR_CODES: readonly TelemetryWorkerErrorCode[] = [
  "worker-error",
  "worker-deserialization",
  "worker-post-failed",
  "worker-disposed",
  "worker-parse-failed",
];
const ALL_SPEED_UNITS: readonly SpeedUnit[] = ["knots", "mps", "kmh"];
const ALL_PENALTY_KINDS: readonly PenaltyKind[] = [
  "buoy",
  "dock",
  "breakwater",
  "boundary",
  "irons-stall",
];
const ALL_COLLISION_KINDS: readonly CollisionKind[] = ["buoy", "dock", "breakwater", "boundary"];
const DYNAMIC_SOURCE_KEYS: ReadonlySet<string> = new Set<`source.${DatasetSourceKind | "none"}`>([
  "source.builtin",
  "source.recorded",
  "source.imported-csv",
  "source.imported-json",
  "source.imported-nmea",
  "source.imported-gpx",
  "source.none",
]);
const DYNAMIC_CONTROLS_KEYS: ReadonlySet<string> = new Set<`controls.${CameraPreset}`>([
  "controls.chase",
  "controls.stern",
  "controls.cockpit",
  "controls.overview",
  "controls.cinematic",
]);

/** Only genuinely dynamic template prefixes built from typed union IDs in non-test code. */
const DYNAMIC_KEY_PREFIX_ALLOWLIST: readonly string[] = [
  "mode.",
  "training.mission.",
  "training.missionDesc.",
  "training.difficulty.",
  "training.cue.",
  "training.cueHint.",
  "training.penaltyKind.",
  "course.presetName.",
  "vessel.",
  "collisionKind.",
  "side.",
  "weather.",
  "field.",
  "derivedFormula.",
  "importIssue.",
  "glossary.",
  "story.tack.",
];

function stubBrowser(language: string, saved: string | null = null) {
  const storage = new Map(saved === null ? [] : [[STORAGE_KEY, saved]]);
  vi.stubGlobal("window", {
    navigator: { language },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
  return storage;
}

const BLOCKED_STORAGE = {
  "access is denied": {
    get localStorage(): Storage {
      throw new DOMException("denied", "SecurityError");
    },
  },
  "its methods throw": {
    localStorage: {
      getItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
    },
  },
};
const blockedStorage = Object.entries(BLOCKED_STORAGE);

function stubBlockedBrowser(language: string, storage: object) {
  vi.stubGlobal(
    "window",
    Object.defineProperties({ navigator: { language } }, Object.getOwnPropertyDescriptors(storage)),
  );
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await i18next.changeLanguage("en");
});

describe("dictionaries", () => {
  it("define the same keys", () => {
    expect(english.size).toBeGreaterThan(100);
    expect([...chinese.keys()].toSorted()).toEqual([...english.keys()].toSorted());
  });

  it("leave no text blank", () => {
    for (const dictionary of [english, chinese])
      for (const [key, text] of dictionary) expect(text.trim(), key).not.toBe("");
  });

  it("use the same placeholders", () => {
    const interpolated = [...english].filter(([, text]) => placeholders(text).length > 0);
    expect(interpolated.length).toBeGreaterThan(0);
    for (const [key, text] of english)
      expect(placeholders(chinese.get(key)!), key).toEqual(placeholders(text));
  });

  it("explain and name every telemetry field", () => {
    expect(TELEMETRY_FIELD_KEYS).toHaveLength(20);
    for (const section of ["derivedFormula", "field"] as const) {
      expect(Object.keys(en[section]).toSorted()).toEqual([...TELEMETRY_FIELD_KEYS].toSorted());
      expect(Object.keys(zhCN[section]).toSorted()).toEqual([...TELEMETRY_FIELD_KEYS].toSorted());
    }
  });

  it("covers all app modes and collision kinds in both locales", () => {
    for (const mode of ["replay", "simulation", "training", "live"] as const) {
      expect(en.mode[mode]).toBeTruthy();
      expect(zhCN.mode[mode]).toBeTruthy();
    }
    for (const kind of ["buoy", "dock", "breakwater", "boundary"] as const) {
      expect(en.collisionKind[kind]).toBeTruthy();
      expect(zhCN.collisionKind[kind]).toBeTruthy();
    }
    for (const source of [
      "builtin",
      "recorded",
      "imported-csv",
      "imported-json",
      "imported-nmea",
      "imported-gpx",
    ] as const) {
      expect(en.source[source]).toBeTruthy();
      expect(zhCN.source[source]).toBeTruthy();
    }
    for (const issue of ["bad-checksum", "file-too-large"] as const) {
      expect(en.importIssue[issue]).toBeTruthy();
      expect(zhCN.importIssue[issue]).toBeTruthy();
    }
    for (const mission of [
      "tack-drill",
      "gybe-trim",
      "windward-leeward",
      "heavy-weather",
      "harbor-approach",
    ] as const) {
      expect(en.training.mission[mission]).toBeTruthy();
      expect(zhCN.training.mission[mission]).toBeTruthy();
      expect(en.training.missionDesc[mission]).toBeTruthy();
      expect(zhCN.training.missionDesc[mission]).toBeTruthy();
    }
    for (const pen of ["buoy", "dock", "breakwater", "boundary", "irons-stall"] as const) {
      expect(en.training.penaltyKind[pen]).toBeTruthy();
      expect(zhCN.training.penaltyKind[pen]).toBeTruthy();
    }
    for (const preset of [
      "windward-leeward",
      "triangle-regatta",
      "nearshore-harbor",
      "custom",
    ] as const) {
      expect(en.course.presetName[preset]).toBeTruthy();
      expect(zhCN.course.presetName[preset]).toBeTruthy();
    }
    for (const weather of ["midday", "golden", "squall", "dusk"] as const) {
      expect(en.weather[weather]).toBeTruthy();
      expect(zhCN.weather[weather]).toBeTruthy();
    }
  });
});

describe("resolveInitialLocale", () => {
  it.each([
    ["zh-CN", "zh-CN"],
    ["zh", "zh-CN"],
    ["ZH-tw", "zh-CN"],
    ["en-US", "zh-CN"],
    ["fr", "zh-CN"],
  ])(
    "defaults to Simplified Chinese for browser %s when no explicit choice is saved",
    (language, locale) => {
      stubBrowser(language);
      expect(resolveInitialLocale()).toBe(locale);
    },
  );

  it("respects the saved choice when explicitly stored", () => {
    stubBrowser("en-US", "zh-CN");
    expect(resolveInitialLocale()).toBe("zh-CN");
    stubBrowser("zh-CN", "en");
    expect(resolveInitialLocale()).toBe("en");
  });

  it("ignores a saved value that is not a supported locale and falls back to zh-CN", () => {
    stubBrowser("en-US", "de");
    expect(resolveInitialLocale()).toBe("zh-CN");
  });

  it("defaults to zh-CN without a browser", () => {
    vi.stubGlobal("window", undefined);
    expect(resolveInitialLocale()).toBe("zh-CN");
  });

  it.each(blockedStorage)("defaults to zh-CN when storage %s", (_, storage) => {
    stubBlockedBrowser("zh-CN", storage);
    expect(resolveInitialLocale()).toBe("zh-CN");
    stubBlockedBrowser("en-US", storage);
    expect(resolveInitialLocale()).toBe("zh-CN");
  });

  it("uses polished natural Chinese maritime copy and distinguishes 3D vs 2D laylines", () => {
    expect(zhCN.weather.golden).toBe("落日金光");
    expect(zhCN.hud.polarEff).toBe("极速效能");
    expect(zhCN.header.presentationShort).toBe("展演");
    expect(zhCN.controls.laylines).toBe("3D 切风线");
    expect(zhCN.chart.laylines).toBe("2D 切风线");
    expect(zhCN.vessel["trainer-7m"]).toBe("7m 龙骨训练艇");
    expect(zhCN.vessel["racer-11m"]).toBe("11m 龙骨赛船");
    expect(zhCN.vessel["cruiser-13m"]).toBe("13m 远航巡航艇");
  });
});

describe("setAppLocale and document metadata sync", () => {
  it("switches the texts at once, remembers the choice, and syncs document.documentElement.lang and document.title", () => {
    const storage = stubBrowser("en-US");
    const doc = { documentElement: { lang: "en" }, title: "" };
    vi.stubGlobal("document", doc);

    setAppLocale("zh-CN");
    expect(i18next.t("import.affectedRows", { rows: 3, firstRow: 7 })).toBe(
      "共 3 行，首见于第 7 行数据。",
    );
    expect(storage.get(STORAGE_KEY)).toBe("zh-CN");
    expect(resolveInitialLocale()).toBe("zh-CN");
    expect(doc.documentElement.lang).toBe("zh-CN");
    expect(doc.title).toBe(zhCN.app.title);

    setAppLocale("en");
    expect(i18next.t("mode.replay")).toBe("Replay");
    expect(doc.documentElement.lang).toBe("en");
    expect(doc.title).toBe(en.app.title);
  });

  it.each(blockedStorage)("still switches the language when storage %s", (_, storage) => {
    stubBlockedBrowser("en-US", storage);
    const doc = { documentElement: { lang: "en" }, title: "" };
    vi.stubGlobal("document", doc);
    expect(() => setAppLocale("zh-CN")).not.toThrow();
    expect(i18next.language).toBe("zh-CN");
    expect(doc.documentElement.lang).toBe("zh-CN");
    expect(doc.title).toBe(zhCN.app.title);
  });

  it("still switches the language without a browser", () => {
    vi.stubGlobal("window", undefined);
    expect(() => setAppLocale("zh-CN")).not.toThrow();
    expect(i18next.language).toBe("zh-CN");
  });
});

describe("exhaustive SSOT completeness", () => {
  const allBuiltInCourses = [DEFAULT_COURSE_SPEC, ...Object.values(COURSE_PRESETS)];

  it("localizes every built-in course ID in zh-CN and en distinct from raw course.id", () => {
    expect(allBuiltInCourses.length).toBeGreaterThanOrEqual(4);
    for (const course of allBuiltInCourses) {
      const zhName = resolveCourseName(course, "zh-CN");
      const enName = resolveCourseName(course, "en");
      expect(zhName.trim(), `zh-CN course ${course.id}`).not.toBe("");
      expect(enName.trim(), `en course ${course.id}`).not.toBe("");
      expect(zhName, `zh-CN course ${course.id} must not leak raw id`).not.toBe(course.id);
      expect(enName, `en course ${course.id} must not leak raw id`).not.toBe(course.id);
      expect(zhName, `zh-CN course ${course.id} should be localized`).not.toBe(enName);
      expect(resolveCourseNameById(course.id, "zh-CN")).toBe(zhName);
      expect(resolveCourseNameById(course.id, "en")).toBe(enName);
    }
  });

  it("localizes every built-in mark ID across DEFAULT_COURSE_SPEC and COURSE_PRESETS", () => {
    const marks = allBuiltInCourses.flatMap((course) => course.marks);
    expect(marks.length).toBeGreaterThanOrEqual(15);
    for (const mark of marks) {
      const zhLabel = resolveMarkLabel(mark, "zh-CN");
      const enLabel = resolveMarkLabel(mark, "en");
      expect(zhLabel.trim(), `zh-CN mark ${mark.id}`).not.toBe("");
      expect(enLabel.trim(), `en mark ${mark.id}`).not.toBe("");
      expect(zhLabel, `zh-CN mark ${mark.id}`).not.toBe(mark.id);
      expect(enLabel, `en mark ${mark.id}`).not.toBe(mark.id);
      expect(zhLabel, `zh-CN mark ${mark.id} should differ from en`).not.toBe(enLabel);
    }
  });

  it("localizes every built-in harbor obstacle ID across COURSE_PRESETS", () => {
    const obstacles = Object.values(COURSE_PRESETS).flatMap((course) => course.obstacles);
    expect(obstacles.length).toBeGreaterThanOrEqual(9);
    for (const obstacle of obstacles) {
      const zhLabel = resolveObstacleLabel(obstacle, "zh-CN");
      const enLabel = resolveObstacleLabel(obstacle, "en");
      expect(zhLabel.trim(), `zh-CN obstacle ${obstacle.id}`).not.toBe("");
      expect(enLabel.trim(), `en obstacle ${obstacle.id}`).not.toBe("");
      expect(zhLabel, `zh-CN obstacle ${obstacle.id}`).not.toBe(obstacle.id);
      expect(enLabel, `en obstacle ${obstacle.id}`).not.toBe(obstacle.id);
      expect(zhLabel, `zh-CN obstacle ${obstacle.id} should differ from en`).not.toBe(enLabel);
    }
  });

  it("localizes all vessel profiles, built-in/coach/rival tracks, missions, grades, error codes, units, penalties, and collisions", () => {
    for (const vesselId of VESSEL_PROFILE_IDS) {
      const zhName = resolveVesselName(vesselId, "zh-CN");
      const enName = resolveVesselName(vesselId, "en");
      expect(zhName.trim()).not.toBe("");
      expect(enName.trim()).not.toBe("");
      expect(zhName).not.toBe(vesselId);
      expect(enName).not.toBe(vesselId);
      expect(zhCN.vessel[vesselId]).toBe(zhName);
      expect(en.vessel[vesselId]).toBe(enName);
    }

    const builtInTracks = [
      createBuiltinTrackGenerator().generate(),
      createDemoComparisonTrack(),
      ...MISSION_IDS.map((missionId) => createCoachReferenceTrack(missionId)),
    ];
    expect(builtInTracks.some((track) => track.meta.id === "demo-rival-2027")).toBe(true);
    for (const track of builtInTracks) {
      const zhName = resolveDatasetDisplayName(track.meta, "zh-CN");
      const enName = resolveDatasetDisplayName(track.meta, "en");
      expect(zhName.trim(), `zh-CN track ${track.meta.id}`).not.toBe("");
      expect(enName.trim(), `en track ${track.meta.id}`).not.toBe("");
      expect(zhName, `zh-CN track ${track.meta.id}`).not.toBe(track.meta.id);
      expect(enName, `en track ${track.meta.id}`).not.toBe(track.meta.id);
      expect(zhName, `zh-CN track ${track.meta.id} should differ from en`).not.toBe(enName);
    }

    for (const missionId of MISSION_IDS) {
      expect(zhCN.training.mission[missionId].trim()).not.toBe("");
      expect(en.training.mission[missionId].trim()).not.toBe("");
      expect(zhCN.training.missionDesc[missionId].trim()).not.toBe("");
      expect(en.training.missionDesc[missionId].trim()).not.toBe("");
      for (const objective of MISSION_SPECS[missionId].objectives) {
        expect(english.get(objective.labelKey)?.trim(), objective.labelKey).toBeTruthy();
        expect(chinese.get(objective.labelKey)?.trim(), objective.labelKey).toBeTruthy();
      }
    }

    for (const grade of ALL_MISSION_GRADES) {
      expect(resolveGradeLabel(grade, "zh-CN").trim(), `zh-CN grade ${grade}`).not.toBe("");
      expect(resolveGradeLabel(grade, "en").trim(), `en grade ${grade}`).not.toBe("");
      expect(SHARED_GRADE_LABELS["zh-CN"][grade]).toBe(resolveGradeLabel(grade, "zh-CN"));
      expect(SHARED_GRADE_LABELS.en[grade]).toBe(resolveGradeLabel(grade, "en"));
    }
    expect(resolveGradeLabel("Incomplete", "zh-CN")).toBe("未完赛");
    expect(resolveGradeLabel("Incomplete", "en")).toBe("Incomplete");

    for (const code of ALL_LIVE_ERROR_CODES) {
      expect(zhCN.live.error[code].trim(), `zh-CN live.error.${code}`).not.toBe("");
      expect(en.live.error[code].trim(), `en live.error.${code}`).not.toBe("");
    }

    for (const code of ALL_WORKER_ERROR_CODES) {
      expect(zhCN.import.workerError[code].trim(), `zh-CN workerError.${code}`).not.toBe("");
      expect(en.import.workerError[code].trim(), `en workerError.${code}`).not.toBe("");
    }

    for (const unit of ALL_SPEED_UNITS) {
      expect(SHARED_UNIT_LABELS["zh-CN"].speed[unit].trim()).not.toBe("");
      expect(SHARED_UNIT_LABELS.en.speed[unit].trim()).not.toBe("");
    }
    expect(SHARED_UNIT_LABELS["zh-CN"].speed.knots).toBe("节");
    expect(SHARED_UNIT_LABELS.en.speed.knots).toBe("kn");

    for (const penalty of ALL_PENALTY_KINDS) {
      expect(zhCN.training.penaltyKind[penalty].trim()).not.toBe("");
      expect(en.training.penaltyKind[penalty].trim()).not.toBe("");
    }
    for (const kind of ALL_COLLISION_KINDS) {
      expect(zhCN.collisionKind[kind].trim()).not.toBe("");
      expect(en.collisionKind[kind].trim()).not.toBe("");
    }
  });

  it("resolves boundary collision labels without ever exposing raw course-windward-leeward", () => {
    const wlCourse = COURSE_PRESETS["windward-leeward"];
    const zhBoundary = resolveCollisionTargetLabel(
      "boundary",
      "course-windward-leeward",
      wlCourse,
      "zh-CN",
    );
    const enBoundary = resolveCollisionTargetLabel(
      "boundary",
      "course-windward-leeward",
      wlCourse,
      "en",
    );
    expect(zhBoundary).toContain("上下风赛道");
    expect(zhBoundary).toContain("边界");
    expect(zhBoundary).not.toContain("course-windward-leeward");
    expect(enBoundary).toContain("Windward-Leeward");
    expect(enBoundary).not.toContain("course-windward-leeward");

    // Also works when course is null (e.g. standalone report export without CourseSpec).
    const zhFallback = resolveCollisionTargetLabel(
      "boundary",
      "course-windward-leeward",
      null,
      "zh-CN",
    );
    const enFallback = resolveCollisionTargetLabel(
      "boundary",
      "course-windward-leeward",
      null,
      "en",
    );
    expect(zhFallback).toBe(zhBoundary);
    expect(enFallback).toBe(enBoundary);
  });

  it("keeps en and zh-CN shared label tables structurally isomorphic and non-empty", () => {
    const tables = [
      SHARED_VESSEL_LABELS,
      SHARED_COURSE_PRESET_NAMES,
      SHARED_COURSE_NAMES,
      SHARED_MARK_LABELS,
      SHARED_OBSTACLE_LABELS,
      SHARED_DATASET_LABELS,
      SHARED_AUTO_NAME_PREFIXES,
      SHARED_MISSION_TITLES,
      SHARED_MISSION_DESCS,
      SHARED_MISSION_DIFFICULTY,
      SHARED_OBJECTIVE_LABELS,
      SHARED_DIMENSION_LABELS,
      SHARED_PENALTY_LABELS,
      SHARED_COLLISION_KIND_LABELS,
      SHARED_GRADE_LABELS,
      SHARED_REPORT_STRINGS,
    ] as const;

    for (const table of tables) {
      const enKeys = Object.keys(table.en).sort();
      const zhKeys = Object.keys(table["zh-CN"]).sort();
      expect(zhKeys).toEqual(enKeys);
      for (const key of enKeys) {
        expect((table.en as Record<string, string>)[key]!.trim().length).toBeGreaterThan(0);
        expect((table["zh-CN"] as Record<string, string>)[key]!.trim().length).toBeGreaterThan(0);
      }
    }

    expect(Object.keys(SHARED_MARK_LABELS.en)).toHaveLength(15);
    expect(Object.keys(SHARED_OBSTACLE_LABELS.en)).toHaveLength(9);
    expect(Object.keys(SHARED_DATASET_LABELS.en)).toHaveLength(7);
    expect(Object.keys(SHARED_OBJECTIVE_LABELS.en)).toHaveLength(11);
    expect(Object.keys(SHARED_DIMENSION_LABELS.en)).toHaveLength(5);
  });

  it("preserves custom renames, special replacement tokens, and structured autoName values", () => {
    expect(
      resolveCourseName({ id: "course-windward-leeward", name: "Club Cup Heat 2" }, "zh-CN"),
    ).toBe("Club Cup Heat 2");
    expect(resolveMarkLabel({ id: "wl-windward", label: "North Pin" }, "zh-CN")).toBe("North Pin");
    expect(resolveObstacleLabel({ id: "bw-west", label: "Outer Wall" }, "zh-CN")).toBe(
      "Outer Wall",
    );

    const wlCourse = {
      id: "course-windward-leeward",
      name: "Windward-Leeward Course",
      marks: [{ ...DEFAULT_COURSE_SPEC.marks[0]!, id: "wl-windward", label: "Windward Mark" }],
      obstacles: [
        createHarborObstacle({
          id: "bw-west",
          label: "West Breakwater",
          kind: "breakwater",
          x: -88,
          z: 0,
          halfWidthM: 60,
          halfLengthM: 6,
          heightM: 7.5,
        }),
      ],
    };
    expect(resolveCollisionTargetLabel("buoy", "wl-windward", wlCourse, "zh-CN")).toBe("上风标");
    expect(resolveCollisionTargetLabel("breakwater", "bw-west", wlCourse, "zh-CN")).toBe(
      "西防波堤",
    );
    expect(resolveCollisionTargetLabel("irons-stall", "irons", wlCourse, "zh-CN")).toBe("禁风区");
    expect(resolveCollisionTargetLabel("irons-stall", "irons", wlCourse, "en")).toBe("No-Go Zone");
    expect(
      resolveCollisionTargetLabel(
        "boundary",
        "custom-1",
        { id: "custom-1", name: "Cup $& Final", marks: [], obstacles: [] },
        "en",
      ),
    ).toBe("Cup $& Final boundary");
    expect(
      resolveCollisionTargetLabel(
        "boundary",
        "custom-1",
        { id: "custom-1", name: "Cup $$ Final", marks: [], obstacles: [] },
        "zh-CN",
      ),
    ).toBe("Cup $$ Final安全边界");

    const recAuto: DatasetAutoName = { kind: "recorded", stamp: "14:22:05" };
    const liveAuto: DatasetAutoName = { kind: "live", stamp: "14:25:10" };
    const missionAuto: DatasetAutoName = {
      kind: "mission",
      missionId: "windward-leeward",
      stamp: "14:30:00",
    };
    expect(
      resolveDatasetDisplayName(
        { id: "rec-1", name: "fallback", source: "recorded", autoName: recAuto },
        "zh-CN",
      ),
    ).toBe("仿真录制 14:22:05");
    expect(
      resolveDatasetDisplayName(
        { id: "live-1", name: "fallback", source: "recorded", autoName: liveAuto },
        "en",
      ),
    ).toBe("Live stream 14:25:10");
    expect(
      resolveDatasetDisplayName(
        { id: "m-1", name: "fallback", source: "recorded", autoName: missionAuto },
        "zh-CN",
      ),
    ).toBe("上下风绕标赛考核 14:30:00");
  });

  it("localizes full offline HTML reports via createReportLocalizer in zh-CN and en with zero leaks", () => {
    const spec = getMissionSpec("windward-leeward");
    const course = getCoursePreset("windward-leeward");
    const vessel = getVesselProfile(spec.vesselProfileId);
    const dataset = createCoachReferenceTrack("windward-leeward");
    const analytics = computeVoyageAnalytics(dataset, vessel);
    const baseScorecard = evaluateMissionRun(spec, dataset.frames, [], null, vessel, { course });
    const scorecard: MissionScorecard = {
      ...baseScorecard,
      distanceM: 2240,
      penalties: [
        {
          id: "pen-boundary",
          kind: "boundary",
          points: 15,
          timestampSec: 12,
          targetId: "course-windward-leeward",
        },
        {
          id: "pen-buoy",
          kind: "buoy",
          points: 10,
          timestampSec: 25,
          targetId: "wl-windward",
        },
        {
          id: "pen-bw",
          kind: "breakwater",
          points: 20,
          timestampSec: 38,
          targetId: "bw-west",
        },
        {
          id: "pen-irons",
          kind: "irons-stall",
          points: 5,
          timestampSec: 50,
          targetId: "irons",
        },
      ],
    };

    const htmlZh = exportScorecardHtml(
      scorecard,
      dataset,
      analytics,
      createReportLocalizer("zh-CN"),
      { course },
    );
    expect(htmlZh).toContain('lang="zh-CN"');
    expect(htmlZh).toContain("11m 龙骨赛船");
    expect(htmlZh).toContain("上下风赛道");
    expect(htmlZh).toContain("教练参考 — 上下风绕标赛考核");
    expect(htmlZh).toContain("<strong>航迹：</strong>");
    expect(htmlZh).toContain(">上风标</text>");
    expect(htmlZh).toContain("上下风赛道安全边界");
    expect(htmlZh).toContain("<td>上风标</td>");
    expect(htmlZh).toContain("<td>西防波堤</td>");
    expect(htmlZh).toContain("<td>禁风区</td>");
    expect(htmlZh).toContain("节");
    expect(htmlZh).toContain("海里");
    expect(htmlZh).toContain("真风速");
    expect(htmlZh).not.toContain("course-windward-leeward");
    expect(htmlZh).not.toContain("wl-windward");
    expect(htmlZh).not.toContain("bw-west");
    expect(htmlZh).not.toContain("Course Completion");
    expect(htmlZh).not.toContain(" kn");

    const htmlEnMps = exportScorecardHtml(
      scorecard,
      dataset,
      analytics,
      createReportLocalizer("en"),
      { course, speedUnit: "mps" },
    );
    expect(htmlEnMps).toContain('lang="en"');
    expect(htmlEnMps).toContain("11m Racing Keelboat");
    expect(htmlEnMps).toContain("TWS ");
    expect(htmlEnMps).toContain("m/s");
    expect(htmlEnMps).not.toContain(" kn");
  });
});

describe("dead-key detector", () => {
  it("verifies every key in en.ts is referenced in non-test src/ files or covered by an explicit dynamic prefix", () => {
    const entries = Object.entries(NON_TEST_SRC_FILES);
    expect(entries.length).toBeGreaterThan(50);

    const combinedSource = entries.map(([, source]) => source).join("\n");
    const orphanedKeys: string[] = [];

    for (const key of english.keys()) {
      const isLiteral =
        combinedSource.includes(`"${key}"`) ||
        combinedSource.includes(`'${key}'`) ||
        combinedSource.includes(`\`${key}\``);
      if (isLiteral) continue;

      const isDynamic =
        DYNAMIC_SOURCE_KEYS.has(key) ||
        DYNAMIC_CONTROLS_KEYS.has(key) ||
        DYNAMIC_KEY_PREFIX_ALLOWLIST.some((prefix) => key.startsWith(prefix));
      if (!isDynamic) {
        orphanedKeys.push(key);
      }
    }

    expect(orphanedKeys, `Orphaned i18n keys found: ${orphanedKeys.join(", ")}`).toEqual([]);
  });
});

describe("static source anti-leak scanner (HARD GATE)", () => {
  it("catches leaks after regex literals and inside JSX text while ignoring real TS/JSX comments", () => {
    const regexAndLeak = 'const re = /[/*]/;\nconst leak = "\u4e2d\u6587";\n';
    expect(scanSourceForLeaks("sample.ts", regexAndLeak)).toEqual([
      'sample.ts:2: raw CJK "\u4e2d\u6587"',
    ]);

    const jsxTextLeak = "export const X = () => <div>/* not a comment */ \u4e2d\u6587</div>;\n";
    expect(scanSourceForLeaks("sample.tsx", jsxTextLeak)).toEqual([
      'sample.tsx:1: raw CJK "\u4e2d\u6587"',
    ]);

    const escapeLeak = 'export const x = "\\u4e2d\\u6587";\n';
    expect(scanSourceForLeaks("sample.ts", escapeLeak)).toEqual([
      'sample.ts:1: CJK unicode escape "\\u4e2d"',
    ]);

    const cleanCommentsOnly =
      "// \u5408\u6cd5\u6ce8\u91ca\nexport const X = () => <div>{/* \u5408\u6cd5 JSX \u6ce8\u91ca */}OK</div>;\n";
    expect(scanSourceForLeaks("sample.tsx", cleanCommentsOnly)).toEqual([]);
  });

  it("forbids raw CJK characters, CJK unicode escapes, Chinese full-width punctuation, and inline isZh branches in non-dictionary src/ modules", () => {
    const scannedEntries = Object.entries(NON_TEST_SRC_FILES).filter(
      ([relPath]) =>
        relPath.startsWith("../../contracts/") ||
        relPath.startsWith("../../adapters/") ||
        relPath.startsWith("../../ui/") ||
        relPath.startsWith("../../scene/"),
    );

    expect(scannedEntries.length).toBeGreaterThan(50);

    const violations: string[] = [];
    for (const [relPath, source] of scannedEntries) {
      const displayPath = relPath.replace(/^\.\.\/\.\.\//, "src/");
      violations.push(...scanSourceForLeaks(displayPath, source));
    }

    expect(violations, `Static i18n leak violations:\n${violations.join("\n")}`).toEqual([]);
  });
});
