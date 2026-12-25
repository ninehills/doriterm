import { Button, SegmentedControl, SettingRow, useT } from "@doriface/ui";
import { openDesktopExternal } from "../desktop/bridge.ts";
import type { DesktopUpdateStatus, UpdateChannel, UpdateSetting } from "../desktop/update-setting.ts";
import { statusLine, useUpdateState } from "./use-update-state.ts";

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
