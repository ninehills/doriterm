import { t } from "@doriface/ui";
import { useEffect, useState } from "react";
import { hostLabel, WEB_ORIGINS } from "../config/origin.ts";
import type { DesktopUpdateStatus, UpdateChannel, UpdateSetting } from "../desktop/update-setting.ts";

/** One line per updater state, so a failed check, a stalled download and a build too old to update are each named. */
export function statusLine(status: DesktopUpdateStatus | null): string {
  if (status === null) return t("Updates come from {host}.", { host: hostLabel(WEB_ORIGINS.getOrigin) });
  switch (status.state) {
    case "idle":
      return t("Doriterm checks for updates at launch and every four hours.");
    case "checking":
      return t("Checking for an update…");
    case "current":
      return t("Doriterm is up to date.");
    case "downloading":
      return t("Downloading Doriterm {version} ({percent}%).", {
        version: status.version,
        percent: status.percent,
      });
    case "manual":
      return t("Doriterm {version} is available. Download the new installer to update.", { version: status.version });
    case "ready":
      return t("Doriterm {version} is downloaded; restart to install it.", { version: status.version });
    case "failed":
      if (status.reason === "check") return t("The update check failed: {message}", { message: status.message });
      if (status.reason === "download") return t("The update download failed: {message}", { message: status.message });
      return status.message;
  }
}

/** The shell's saved channel and the updater's status, subscribed while mounted and stopped on unmount (#2252). */
export function useUpdateState(setting: UpdateSetting) {
  const [channel, setChannel] = useState<UpdateChannel | null>(null);
  const [status, setStatus] = useState<DesktopUpdateStatus | null>(null);
  useEffect(() => {
    let live = true;
    setting.channel().then(
      (saved) => live && setChannel(saved),
      (error: unknown) => console.error(`update channel: ${String(error)}`),
    );
    const stop = setting.onStatus((next) => live && setStatus(next));
    return () => {
      live = false;
      stop();
    };
  }, [setting]);
  return { channel, setChannel, status };
}
