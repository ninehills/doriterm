import { ZH_CN_FLOWS } from "./zh-CN-flows.ts";
import { ZH_CN_SETTINGS } from "./zh-CN-settings.ts";
import { ZH_CN_WORKSPACE } from "./zh-CN-workspace.ts";

export const ZH_CN: Readonly<Record<string, string>> = {
  ...ZH_CN_WORKSPACE,
  ...ZH_CN_FLOWS,
  ...ZH_CN_SETTINGS,
};
