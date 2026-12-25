import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "@/store";
import { useSafeDialogBackdrop } from "../layers";
import { FOCUS_RING } from "./controls";

interface ShortcutItem {
  readonly keys: readonly string[];
  readonly labelKey:
    | "shortcuts.playPause"
    | "shortcuts.stepReplay"
    | "shortcuts.cameras"
    | "shortcuts.toggleHud"
    | "shortcuts.toggleChart"
    | "shortcuts.toggleAnalytics"
    | "shortcuts.toggleAudio"
    | "shortcuts.presentation"
    | "shortcuts.help"
    | "shortcuts.helmSteer"
    | "shortcuts.helmCenter"
    | "shortcuts.helmMain"
    | "shortcuts.helmJib"
    | "shortcuts.helmReef";
}

const GROUPS: readonly {
  readonly titleKey: "shortcuts.groupPlayback" | "shortcuts.groupView" | "shortcuts.groupHelm";
  readonly items: readonly ShortcutItem[];
}[] = [
  {
    titleKey: "shortcuts.groupPlayback",
    items: [
      { keys: ["Space"], labelKey: "shortcuts.playPause" },
      { keys: ["[", "]"], labelKey: "shortcuts.stepReplay" },
    ],
  },
  {
    titleKey: "shortcuts.groupView",
    items: [
      { keys: ["1", "2", "3", "4", "5"], labelKey: "shortcuts.cameras" },
      { keys: ["H"], labelKey: "shortcuts.toggleHud" },
      { keys: ["T"], labelKey: "shortcuts.toggleChart" },
      { keys: ["G"], labelKey: "shortcuts.toggleAnalytics" },
      { keys: ["M"], labelKey: "shortcuts.toggleAudio" },
      { keys: ["P"], labelKey: "shortcuts.presentation" },
      { keys: ["?"], labelKey: "shortcuts.help" },
    ],
  },
  {
    titleKey: "shortcuts.groupHelm",
    items: [
      { keys: ["A", "D"], labelKey: "shortcuts.helmSteer" },
      { keys: ["Space"], labelKey: "shortcuts.helmCenter" },
      { keys: ["Q", "E"], labelKey: "shortcuts.helmMain" },
      { keys: ["Z", "C"], labelKey: "shortcuts.helmJib" },
      { keys: ["R"], labelKey: "shortcuts.helmReef" },
    ],
  },
];

export function ShortcutHelpModal() {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const open = useAppStore((state) => state.shortcutHelpOpen);
  const setOpen = useAppStore((state) => state.setShortcutHelpOpen);
  const handleClose = useCallback(() => setOpen(false), [setOpen]);
  const backdropHandlers = useSafeDialogBackdrop(handleClose);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      data-testid="shortcut-help-modal"
      aria-modal="true"
      aria-labelledby="shortcut-help-title"
      onClose={handleClose}
      {...backdropHandlers}
      className="pointer-events-auto m-auto w-[min(36rem,calc(100vw-2rem))] rounded-2xl border border-white/15 bg-slate-950/92 text-slate-100 shadow-2xl backdrop-blur-xl backdrop:bg-slate-950/55"
    >
      <div className="flex max-h-[calc(100dvh-4rem)] flex-col">
        <header className="flex items-center justify-between border-b border-white/10 px-5 py-3">
          <h2 id="shortcut-help-title" className="text-sm font-semibold text-slate-50">
            {t("shortcuts.title")}
          </h2>
          <button
            type="button"
            data-testid="btn-shortcut-help-close"
            aria-label={t("shortcuts.close")}
            onClick={() => setOpen(false)}
            className={`grid size-8 cursor-pointer place-items-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
          >
            ×
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {GROUPS.map(({ titleKey, items }) => (
            <section key={titleKey} className="space-y-2">
              <h3 className="text-xs font-semibold text-cyan-200/90">{t(titleKey)}</h3>
              <ul className="space-y-1.5">
                {items.map(({ keys, labelKey }) => (
                  <li
                    key={labelKey}
                    className="flex items-center justify-between gap-3 rounded-lg border border-white/5 bg-white/[0.03] px-3 py-1.5 text-xs"
                  >
                    <span className="text-slate-200">{t(labelKey)}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {keys.map((key) => (
                        <kbd
                          key={key}
                          className="rounded border border-white/20 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] font-medium text-cyan-100"
                        >
                          {key === "Space" ? t("shortcuts.keySpace") : key}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </dialog>
  );
}
