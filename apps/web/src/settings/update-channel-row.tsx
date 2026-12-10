import { Button, SegmentedControl, SettingRow, t, useT } from "@doriface/ui";
import { useEffect, useState } from "react";
import { hostLabel, WEB_ORIGINS } from "../config/origin.ts";
import { openDesktopExternal } from "../desktop/bridge.ts";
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

export function UpdateChannelRowView({
  channel,
  status,
  onChannelChange,
  onCheck,
  onDownload,
}: {
  readonly channel: UpdateChannel | null;
  readonly status: DesktopUpdateStatus | null;
  readonly onChannelChange: (next: UpdateChannel) => void;
  readonly onCheck: () => void;
  readonly onDownload: (url: string) => void;
}) {
  const tr = useT();
  const busy = status?.state === "checking" || status?.state === "downloading";
  const channels = [
    { value: "stable", label: tr("Stable") },
    { value: "beta", label: tr("Beta") },
  ] as const;
  return (
    <SettingRow
      id="setting-update-channel"
      title={tr("Update channel")}
      description={statusLine(status)}
      control={
        <div className="flex items-center gap-2">
          {channel === null ? null : (
            <SegmentedControl<UpdateChannel>
              label={tr("Update channel")}
              options={channels}
              value={channel}
              onValueChange={onChannelChange}
            />
          )}
          {status?.state === "manual" ? (
            <Button variant="primary" onClick={() => onDownload(status.url)}>
              {tr("Download update")}
            </Button>
          ) : null}
          <Button disabled={busy} onClick={onCheck}>
            {tr("Check now")}
          </Button>
        </div>
      }
    />
  );
}

/**
 * The desktop app's Update channel (#1969): stable by default, beta for prereleases. The control waits for the shell's
 * saved channel and goes back when the shell did not keep a change; the description is the updater's status.
 */
export function UpdateChannelRow({ setting }: { readonly setting: UpdateSetting }) {
  const { channel, setChannel, status } = useUpdateState(setting);
  const change = (next: UpdateChannel): void => {
    const was = channel;
    setChannel(next);
    setting.setChannel(next).then(
      (kept) => kept || setChannel(was),
      (error: unknown) => {
        console.error(`update channel: ${String(error)}`);
        setChannel(was);
      },
    );
  };
  return (
    <UpdateChannelRowView
      channel={channel}
      status={status}
      onChannelChange={change}
      onCheck={() => void setting.check()}
      onDownload={(url) => (setting.openDownload ?? openDesktopExternal)(url)}
    />
  );
}
