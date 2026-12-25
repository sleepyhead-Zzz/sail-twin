import type { Dictionary } from "../en";
import { zhCommon } from "./common";
import { zhHud } from "./hud";
import { zhTraining } from "./training";
import { zhWorkbench } from "./workbench";

export const zhCN: Dictionary = {
  ...zhCommon,
  ...zhHud,
  ...zhWorkbench,
  ...zhTraining,
};
