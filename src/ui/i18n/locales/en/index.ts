import { enCommon } from "./common";
import { enHud } from "./hud";
import { enTraining } from "./training";
import { enWorkbench } from "./workbench";

/** Source dictionary: its keys and placeholders define what every other locale must provide. */
export const en = {
  ...enCommon,
  ...enHud,
  ...enWorkbench,
  ...enTraining,
} as const;

/** Recursive mirror of `en` with free text, so a missing or misspelt key fails to compile. */
export type DeepStringDictionary<T> = {
  readonly [Key in keyof T]: T[Key] extends string ? string : DeepStringDictionary<T[Key]>;
};

export type Dictionary = DeepStringDictionary<typeof en>;
