import { Button, Dialog, Notice, SettingRow, Switch, useT, useToastManager } from "@doriface/ui";
import { useState } from "react";
import { hostLabel, WEB_ORIGINS } from "../config/origin.ts";
import { openPolicyLink } from "../desktop/telemetry-bridge.ts";
import type { HostSyncStatus, TelemetryForgetAnswer } from "../telemetry/consent.ts";
import { ENV_DISABLED_REASON, TELEMETRY_LINKS } from "../telemetry/feature-flag.ts";
import { forgetTelemetryData, telemetryConsentStore, useTelemetryConsent } from "../telemetry/runtime.ts";
import { SectionHeader, SettingsCard } from "./settings-layout.tsx";

function hostSyncText(status: HostSyncStatus, tr: ReturnType<typeof useT>): string {
  switch (status.state) {
    case "synced":
      return tr("Synced to this computer's bundled doriface-host.");
    case "idle":
      return tr("Applies automatically when this computer's bundled doriface-host starts.");
    case "unavailable":
      return tr("Could not reach the running host ({reason}); applies on next host start.", { reason: status.reason });
  }
}

function forgetSummary({ result, hostForgotten }: TelemetryForgetAnswer, tr: ReturnType<typeof useT>): string {
  const host = hostForgotten ? ` ${tr("Bundled host data was cleared too.")}` : "";
  if (result.kind === "remote_failed") {
    return `${tr("The unsent local queue was cleared, but the erasure request did not reach the collector, so the install ID was kept to retry. Try again later.")}${host}`;
  }
  if (result.remoteScheduled) {
    return `${tr("Erasure requested (completes within {days} days), local queue cleared, and install ID deleted.", {
      days: String(result.deadlineDays ?? 30),
    })}${host}`;
  }
  return `${tr("Local telemetry queue cleared. No collector records existed for this device.")}${host}`;
}

const reportError = (error: unknown): void => console.error(`telemetry consent: ${String(error)}`);

/**
 * Settings > Privacy: independent switches for usage analytics (OTLP) and crash reporting (Sentry), one-click Turn off
 * all, local queue deletion on opt-out, collector `/v1/forget` erasure, and Desktop -> bundled Host sync (#3471).
 */
export function PrivacySection() {
  const tr = useT();
  const { status, hostSync, usageOn: usageChecked, crashOn: crashChecked } = useTelemetryConsent();
  const { featureEnabled, envDisabled, sentryEnvDisabled } = status;
  const [confirmForget, setConfirmForget] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [lastForget, setLastForget] = useState<string | null>(null);
  const toast = useToastManager();

  const collectorHost = hostLabel(WEB_ORIGINS.telemetryEndpoint);
  const allOff = !usageChecked && !crashChecked;

  const runForget = async (): Promise<void> => {
    setForgetting(true);
    try {
      const outcome = await forgetTelemetryData();
      const summary = forgetSummary(outcome, tr);
      setLastForget(summary);
      setConfirmForget(false);
      toast.add({
        title: outcome.result.kind === "remote_failed" ? tr("Local data cleared") : tr("Telemetry data deleted"),
        description: summary,
      });
    } finally {
      setForgetting(false);
    }
  };

  return (
    <>
      <p className="max-w-measure px-(--settings-caption-inset) text-(length:--settings-row-detail) leading-5 text-pretty text-muted-foreground">
        {tr(
          "Terminal output, commands, file paths, keys, and secrets are end-to-end encrypted and never collected. Changes take effect immediately.",
        )}
      </p>
      {featureEnabled ? null : (
        <Notice tone="info" title={tr("Collection is paused in this build")}>
          {tr(
            "Telemetry and crash reporting are turned off by default in this build and send nothing over the network. Your preferences below are saved and will be honored if enabled.",
          )}
        </Notice>
      )}
      <section className="flex flex-col">
        <SectionHeader title={tr("Diagnostics & analytics")} />
        <SettingsCard>
          {envDisabled ? (
            <SettingRow
              id="setting-privacy-analytics"
              inline
              title={tr("Usage analytics")}
              description={tr(
                "Anonymous app launch, pairing, session, and mesh events sent over OTLP to {host}. Turning off deletes any unsent local queue immediately.",
                { host: collectorHost },
              )}
              disabledReason={tr(ENV_DISABLED_REASON)}
              control={(reason) => <Switch aria-label={tr("Usage analytics")} checked={false} disabled {...reason} />}
            />
          ) : (
            <SettingRow
              id="setting-privacy-analytics"
              inline
              title={tr("Usage analytics")}
              description={tr(
                "Anonymous app launch, pairing, session, and mesh events sent over OTLP to {host}. Turning off deletes any unsent local queue immediately.",
                { host: collectorHost },
              )}
              control={
                <Switch
                  aria-label={tr("Usage analytics")}
                  checked={usageChecked}
                  onCheckedChange={(checked) => telemetryConsentStore.setUsageAnalytics(checked).catch(reportError)}
                />
              }
            />
          )}
          {sentryEnvDisabled ? (
            <SettingRow
              id="setting-privacy-crash"
              inline
              title={tr("Crash reports")}
              description={tr(
                "Error and crash diagnostics only. Performance traces, session replays, terminal buffers, and IP addresses are disabled.",
              )}
              disabledReason={tr(ENV_DISABLED_REASON)}
              control={(reason) => <Switch aria-label={tr("Crash reports")} checked={false} disabled {...reason} />}
            />
          ) : (
            <SettingRow
              id="setting-privacy-crash"
              inline
              title={tr("Crash reports")}
              description={tr(
                "Error and crash diagnostics only. Performance traces, session replays, terminal buffers, and IP addresses are disabled.",
              )}
              control={
                <Switch
                  aria-label={tr("Crash reports")}
                  checked={crashChecked}
                  onCheckedChange={(checked) => telemetryConsentStore.setCrashReporting(checked).catch(reportError)}
                />
              }
            />
          )}
          <SettingRow
            id="setting-privacy-opt-out"
            inline
            title={tr("Turn off all telemetry")}
            description={tr(
              "Turns off both usage analytics and crash reports at once, clears any unsent local queue, and updates this computer's host.",
            )}
            control={
              <Button
                variant="secondary"
                disabled={allOff}
                onClick={() => {
                  telemetryConsentStore.declineAll().catch(reportError);
                  toast.add({
                    title: tr("All telemetry turned off"),
                    description: tr("Usage analytics and crash reports are disabled and the local queue was cleared."),
                  });
                }}
              >
                {tr("Turn off all")}
              </Button>
            }
          />
        </SettingsCard>
      </section>
      <section className="flex flex-col">
        <SectionHeader title={tr("Your data")} />
        <SettingsCard>
          <SettingRow
            id="setting-privacy-delete"
            inline
            title={tr("Delete my telemetry data")}
            description={
              lastForget ??
              tr(
                "Deletes the local queue, rotates and removes this device's random install ID, and submits an erasure request to the collector.",
              )
            }
            control={
              <Button variant="secondary" onClick={() => setConfirmForget(true)}>
                {tr("Delete data…")}
              </Button>
            }
          />
          {telemetryConsentStore.desktop ? (
            <SettingRow title={tr("Bundled host daemon")} description={hostSyncText(hostSync, tr)} control={null} />
          ) : null}
          <SettingRow
            inline
            title={tr("Privacy policy")}
            description={tr("How Doriterm handles data, international transfers, and your rights.")}
            control={
              <Button variant="secondary" onClick={() => openPolicyLink(TELEMETRY_LINKS.privacy)}>
                {tr("Open")}
              </Button>
            }
          />
          <SettingRow
            inline
            title={tr("Telemetry notice")}
            description={tr("Exact list of telemetry fields, retention windows, and opt-out controls.")}
            control={
              <Button variant="secondary" onClick={() => openPolicyLink(TELEMETRY_LINKS.telemetry)}>
                {tr("Open")}
              </Button>
            }
          />
        </SettingsCard>
      </section>
      <Dialog
        open={confirmForget}
        onOpenChange={setConfirmForget}
        alert
        title={tr("Delete telemetry data?")}
        description={tr(
          "This clears any unsent local events, submits a deletion request for this device's random install ID to {host}, and deletes the local install ID.",
          { host: collectorHost },
        )}
        actions={
          <>
            <Button variant="ghost" disabled={forgetting} onClick={() => setConfirmForget(false)}>
              {tr("Cancel")}
            </Button>
            <Button variant="destructive" loading={forgetting} onClick={() => void runForget()}>
              {tr("Delete data")}
            </Button>
          </>
        }
      />
    </>
  );
}
