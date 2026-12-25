import { t } from "@doriface/ui";
import { hostLabel, WEB_ORIGINS } from "../config/origin.ts";
import type { DesktopUpdateNotice } from "../desktop/update-setting.ts";

/**
 * The one toast a staged update owns: ready, then restarting, replace each other in place, and someone coming back
 * during the countdown closes it. The outcome after a restart is a toast of its own.
 */
export const UPDATE_TOAST_ID = "desktop-update";

export interface UpdateToast {
  readonly id?: string;
  readonly type: "info" | "warning" | "success";
  readonly title: string;
  readonly description: string;
  /** Auto-dismiss after this many ms; the toast stack's default when absent. */
  readonly timeout?: number;
  /** Offers Restart now, which installs the staged update at once. */
  readonly restart: boolean;
}

const sentence = (reason: string): string => `${reason.replace(/[.\s]+$/, "")}.`;

/** The toast for `notice`, or null when the update toast should close (someone came back during the countdown). */
export function updateToast(notice: DesktopUpdateNotice): UpdateToast | null {
  const version = notice.version;
  const host = hostLabel(WEB_ORIGINS.getOrigin);
  switch (notice.kind) {
    case "ready":
      return {
        id: UPDATE_TOAST_ID,
        type: "info",
        title: t("Doriterm {version} is ready", { version }),
        description: notice.automatic
          ? t("It installs the next time you are away for 15 minutes. Terminals keep running.")
          : t("Restart to install it, or it installs when you quit Doriterm."),
        timeout: 10_000,
        restart: true,
      };
    case "restarting":
      return {
        id: UPDATE_TOAST_ID,
        type: "warning",
        title: t("Restarting to update in {seconds} seconds", { seconds: notice.seconds }),
        description: t(
          "Doriterm {version} installs while you are away, and terminals keep running. Press a key or move the mouse to put it off.",
          { version },
        ),
        timeout: notice.seconds * 1000,
        restart: true,
      };
    case "postponed":
      return null;
    case "refused":
      return {
        id: UPDATE_TOAST_ID,
        type: "warning",
        title: t("Doriterm {version} could not be installed", { version }),
        description: t(
          "{reason} Doriterm keeps running on this version. Try again, or download {version} from {host}.",
          { reason: sentence(notice.message), version, host },
        ),
        restart: false,
      };
    case "no-space":
      return {
        type: "warning",
        title: t("Doriterm {version} was not installed", { version }),
        description:
          notice.drive === null
            ? t(
                "It needs {needsMb} MB of free space, and {freeMb} MB were free. You still have the version from before. Free some space, then restart Doriterm to update.",
                { needsMb: notice.needsMb, freeMb: notice.freeMb },
              )
            : t(
                "It needs {needsMb} MB of free space on {drive}, and {freeMb} MB were free. You still have the version from before. Free some space, then restart Doriterm to update.",
                { needsMb: notice.needsMb, drive: notice.drive, freeMb: notice.freeMb },
              ),
        timeout: 60_000,
        restart: false,
      };
    case "installed":
      return {
        type: "success",
        title: t("Updated to Doriterm {version}", { version }),
        description: t("Installed while you were away. Your terminals kept running."),
        restart: false,
      };
    case "not-installed":
      if (notice.asked)
        return {
          type: "warning",
          title: t("Doriterm {version} was not installed", { version }),
          description:
            notice.why === undefined
              ? t(
                  "You still have the version from before. Restart to update again, or download {version} from {host}.",
                  { version, host },
                )
              : t(
                  "{reason} You still have the version from before. Restart to update again, or download {version} from {host}.",
                  { reason: sentence(notice.why), version, host },
                ),
          timeout: 60_000,
          restart: false,
        };
      return {
        type: "warning",
        title: t("Doriterm {version} did not install on its own", { version }),
        description: t("It installs when you quit Doriterm. Automatic installs skip this version."),
        restart: false,
      };
  }
}
