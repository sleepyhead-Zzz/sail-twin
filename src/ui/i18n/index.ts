import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { normalizeLocale, type AppLocale } from "@/contracts";
import { en } from "./locales/en";
import { zhCN } from "./locales/zh-CN";

export type { AppLocale };

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "translation";
    resources: { translation: typeof en };
  }
}

export const STORAGE_KEY = "vela-sim.locale";

/** Null without a browser, and where the browser denies access to storage. */
function readSavedLocale(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** The saved choice if explicitly stored; otherwise Simplified Chinese by default. */
export function resolveInitialLocale(): AppLocale {
  const saved = readSavedLocale();
  if (saved === "zh-CN" || saved === "en") return saved;
  return "zh-CN";
}

export function getActiveLocale(): AppLocale {
  return normalizeLocale(i18next.language);
}

function syncDocumentMetadata(locale: AppLocale): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale;
  document.title = i18next.t("app.title", { lng: locale });
}

export function setAppLocale(locale: AppLocale): void {
  void i18next.changeLanguage(locale);
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch (error) {
    // Storage is denied or full: the choice still holds for this visit.
    console.warn("Could not save the language choice", error);
  }
}

i18next.on("languageChanged", (locale) => {
  syncDocumentMetadata(normalizeLocale(locale));
});

// Bundled dictionaries make this synchronous, so the first render is already translated.
void i18next.use(initReactI18next).init({
  resources: { en: { translation: en }, "zh-CN": { translation: zhCN } },
  lng: resolveInitialLocale(),
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});

syncDocumentMetadata(getActiveLocale());

export { i18next };
