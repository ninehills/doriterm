import { Button, SegmentedControl, SettingRow } from "@doriface/ui";
import { useEffect, useState } from "react";
import { hostLabel, WEB_ORIGINS } from "../config/origin.ts";
import { openDesktopExternal } from "../desktop/bridge.ts";
import type { DesktopUpdateStatus, UpdateChannel, UpdateSetting } from "../desktop/update-setting.ts";

const CHANNELS = [
  { value: "stable", label: "Stable" },
  { value: "beta", label: "Beta" },
] as const;

/** One line per updater state, so a failed check, a stalled download and a build too old to update are each named. */
export function statusLine(status: DesktopUpdateStatus | null): string {
  if (status === null) return `Updates come from ${hostLabel(WEB_ORIGINS.getOrigin)}.`;
  switch (status.state) {
    case "idle":
      return "Doriterm checks for updates at launch and every four hours.";
    case "checking":
      return "Checking for an update…";
    case "current":
      return "Doriterm is up to date.";
    case "downloading":
      return `Downloading Doriterm ${status.version} (${status.percent}%).`;
    case "manual":
      return `Doriterm ${status.version} is available. Download the new installer to update.`;
    case "ready":
      return `Doriterm ${status.version} is downloaded; restart to install it.`;
    case "failed":
      if (status.reason === "check") return `The update check failed: ${status.message}`;
      if (status.reason === "download") return `The update download failed: ${status.message}`;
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
  const busy = status?.state === "checking" || status?.state === "downloading";
  return (
    <SettingRow
      title="Update channel"
      description={statusLine(status)}
      control={
        <div className="flex items-center gap-2">
          {channel === null ? null : (
            <SegmentedControl<UpdateChannel>
              label="Update channel"
              options={CHANNELS}
              value={channel}
              onValueChange={onChannelChange}
            />
          )}
          {status?.state === "manual" ? (
            <Button variant="primary" onClick={() => onDownload(status.url)}>
              Download update
            </Button>
          ) : null}
          <Button disabled={busy} onClick={onCheck}>
            Check now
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
