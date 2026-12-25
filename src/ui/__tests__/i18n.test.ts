import { afterEach, describe, expect, it, vi } from "vitest";
import { TELEMETRY_FIELD_KEYS } from "@/contracts";
import { STORAGE_KEY, i18next, resolveInitialLocale, setAppLocale } from "../i18n";
import { en } from "../i18n/locales/en";
import { zhCN } from "../i18n/locales/zh-CN";

function flatten(dictionary: object, prefix = ""): Map<string, string> {
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries(dictionary)) {
    if (typeof value === "string") entries.set(prefix + key, value);
    else for (const [path, text] of flatten(value, `${prefix}${key}.`)) entries.set(path, text);
  }
  return entries;
}

const placeholders = (text: string) =>
  [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(([, name]) => name).toSorted();

const english = flatten(en);
const chinese = flatten(zhCN);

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
    ["en-US", "en"],
    ["fr", "en"],
  ])("follows a browser set to %s", (language, locale) => {
    stubBrowser(language);
    expect(resolveInitialLocale()).toBe(locale);
  });

  it("puts the saved choice before the browser's language", () => {
    stubBrowser("en-US", "zh-CN");
    expect(resolveInitialLocale()).toBe("zh-CN");
    stubBrowser("zh-CN", "en");
    expect(resolveInitialLocale()).toBe("en");
  });

  it("ignores a saved value that is not a supported locale", () => {
    stubBrowser("zh-CN", "de");
    expect(resolveInitialLocale()).toBe("zh-CN");
  });

  it("is English without a browser", () => {
    vi.stubGlobal("window", undefined);
    expect(resolveInitialLocale()).toBe("en");
  });

  it.each(blockedStorage)("follows the browser's language when storage %s", (_, storage) => {
    stubBlockedBrowser("zh-CN", storage);
    expect(resolveInitialLocale()).toBe("zh-CN");
    stubBlockedBrowser("en-US", storage);
    expect(resolveInitialLocale()).toBe("en");
  });
});

describe("setAppLocale", () => {
  it("switches the texts at once, remembers the choice and updates the document language", () => {
    const storage = stubBrowser("en-US");
    const documentElement = { lang: "en" };
    vi.stubGlobal("document", { documentElement });
    setAppLocale("zh-CN");
    expect(i18next.t("import.affectedRows", { rows: 3, firstRow: 7 })).toBe(
      "共 3 行，首见于第 7 行数据。",
    );
    expect(storage.get(STORAGE_KEY)).toBe("zh-CN");
    expect(resolveInitialLocale()).toBe("zh-CN");
    expect(documentElement.lang).toBe("zh-CN");

    setAppLocale("en");
    expect(i18next.t("mode.replay")).toBe("Replay");
    expect(documentElement.lang).toBe("en");
  });

  it.each(blockedStorage)("still switches the language when storage %s", (_, storage) => {
    stubBlockedBrowser("en-US", storage);
    const documentElement = { lang: "en" };
    vi.stubGlobal("document", { documentElement });
    expect(() => setAppLocale("zh-CN")).not.toThrow();
    expect(i18next.language).toBe("zh-CN");
    expect(documentElement.lang).toBe("zh-CN");
  });

  it("still switches the language without a browser", () => {
    vi.stubGlobal("window", undefined);
    expect(() => setAppLocale("zh-CN")).not.toThrow();
    expect(i18next.language).toBe("zh-CN");
  });
});
