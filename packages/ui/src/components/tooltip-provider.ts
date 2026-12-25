import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";

/**
 * The app root mounts this before its first paint, so it lives apart from Tooltip: a module the initial chunk holds
 * carries every export with it, and Tooltip's popup and positioning code would ride along (budget B10, #3459 S2).
 */
export const TooltipProvider = BaseTooltip.Provider;
