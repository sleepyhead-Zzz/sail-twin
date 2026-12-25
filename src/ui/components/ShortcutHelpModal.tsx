import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "@/store";
import { ModalDialog } from "./ModalDialog";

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
  const open = useAppStore((state) => state.shortcutHelpOpen);
  const setOpen = useAppStore((state) => state.setShortcutHelpOpen);
  const handleClose = useCallback(() => setOpen(false), [setOpen]);

  return (
    <ModalDialog
      open={open}
      onClose={handleClose}
      testId="shortcut-help-modal"
      titleId="shortcut-help-title"
      title={t("shortcuts.title")}
      closeTestId="btn-shortcut-help-close"
      closeLabel={t("shortcuts.close")}
    >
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
    </ModalDialog>
  );
}
