import { Fragment, useState } from "react";
import { useT } from "../i18n.ts";
import { cn } from "../lib/cn.ts";
import { Button } from "./button.tsx";
import { Dialog } from "./dialog.tsx";
import { Switch } from "./switch.tsx";

export interface TelemetryConsentChoice {
  readonly usageAnalytics: "accepted" | "declined";
  readonly crashReporting: "accepted" | "declined";
}

export interface TelemetryConsentDialogProps {
  readonly open: boolean;
  readonly privacyUrl: string;
  readonly telemetryUrl: string;
  readonly telemetryHost?: string | undefined;
  readonly usageDisabledReason?: string | undefined;
  readonly crashDisabledReason?: string | undefined;
  readonly onOpenLink?: (href: string) => void;
  readonly onSubmit: (choice: TelemetryConsentChoice) => void;
  readonly onDeclineAll: () => void;
}

/**
 * One-time first-run telemetry and diagnostics choice modal (Policy A, #3471).
 *
 * Non-dismissable until a choice is recorded (`alert` dialog): nothing is sent before the person answers, and
 * Decline all turns everything off in one click.
 */
export function TelemetryConsentDialog({
  open,
  privacyUrl,
  telemetryUrl,
  telemetryHost,
  usageDisabledReason,
  crashDisabledReason,
  onOpenLink,
  onSubmit,
  onDeclineAll,
}: TelemetryConsentDialogProps) {
  const t = useT();
  // Both start off: sharing is something the person turns on, never something they have to find and turn off.
  const [usageOn, setUsageOn] = useState(false);
  const [crashOn, setCrashOn] = useState(false);
  const [refused, setRefused] = useState(false);
  const endpointHost =
    telemetryHost ?? (URL.canParse(telemetryUrl) ? new URL(telemetryUrl).host : "dori.ninehills.tech");

  const effectiveUsage = usageDisabledReason === undefined && usageOn;
  const effectiveCrash = crashDisabledReason === undefined && crashOn;
  const primaryLabel = effectiveUsage || effectiveCrash ? t("Allow selected") : t("Continue without sending");

  const linkProps = (href: string) =>
    onOpenLink === undefined
      ? { href, target: "_blank", rel: "noopener noreferrer" }
      : {
          href,
          onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
            event.preventDefault();
            onOpenLink(href);
          },
        };

  return (
    <Dialog
      open={open}
      alert
      onOpenChange={(next) => {
        if (!next) setRefused(true);
      }}
      title={t("Diagnostics and usage analytics")}
      description={t(
        "Choose what Doriterm may share to improve reliability. Terminal output, commands, file paths, keys, and secrets are never collected.",
      )}
      className="w-[min(32rem,calc(100%-2rem))]"
      actions={
        <>
          <Button variant="secondary" onClick={onDeclineAll}>
            {t("Decline all")}
          </Button>
          <Button
            variant="primary"
            onClick={() =>
              onSubmit({
                usageAnalytics: effectiveUsage ? "accepted" : "declined",
                crashReporting: effectiveCrash ? "accepted" : "declined",
              })
            }
          >
            {primaryLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
          <div className="flex items-start justify-between gap-4 p-3.5">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">{t("Usage analytics")}</p>
              <p className="mt-0.5 text-xs leading-5 text-pretty text-muted-foreground">
                {t(
                  "Anonymous app launch, pairing, session, and mesh events sent over OTLP to {host} using a random install ID.",
                  { host: endpointHost },
                )}
              </p>
              {usageDisabledReason === undefined ? null : (
                <p className="mt-1 text-xs text-muted-foreground">{usageDisabledReason}</p>
              )}
            </div>
            <Switch
              aria-label={t("Usage analytics")}
              checked={effectiveUsage}
              disabled={usageDisabledReason !== undefined}
              onCheckedChange={(checked) => setUsageOn(checked)}
            />
          </div>
          <div className="flex items-start justify-between gap-4 p-3.5">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">{t("Crash reports")}</p>
              <p className="mt-0.5 text-xs leading-5 text-pretty text-muted-foreground">
                {t(
                  "Error and crash diagnostics only. Performance traces, terminal buffers, and IP addresses are never sent.",
                )}
              </p>
              {crashDisabledReason === undefined ? null : (
                <p className="mt-1 text-xs text-muted-foreground">{crashDisabledReason}</p>
              )}
            </div>
            <Switch
              aria-label={t("Crash reports")}
              checked={effectiveCrash}
              disabled={crashDisabledReason !== undefined}
              onCheckedChange={(checked) => setCrashOn(checked)}
            />
          </div>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          {t("Read our {privacyPolicy} and {telemetryNotice}.")
            .split(/(\{privacyPolicy\}|\{telemetryNotice\})/)
            .map((part, index) => {
              if (part === "{privacyPolicy}") {
                return (
                  <a
                    key={index}
                    {...linkProps(privacyUrl)}
                    className="text-foreground underline underline-offset-2 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {t("Privacy Policy")}
                  </a>
                );
              }
              if (part === "{telemetryNotice}") {
                return (
                  <a
                    key={index}
                    {...linkProps(telemetryUrl)}
                    className="text-foreground underline underline-offset-2 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {t("Telemetry Notice")}
                  </a>
                );
              }
              return <Fragment key={index}>{part}</Fragment>;
            })}
        </p>
        <p
          data-consent-hint=""
          className={cn(
            "text-xs leading-5 transition-colors",
            refused ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          {t(
            "Nothing is sent until you choose. You can change your choice or delete your data anytime in Settings > Privacy.",
          )}
        </p>
      </div>
    </Dialog>
  );
}
