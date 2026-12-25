import {
  Button,
  SegmentedControl,
  SettingRow,
  Switch,
  setLocalePreference,
  useLocalePreference,
  useT,
  type LocalePreference,
} from "@doriface/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { desktopBackgroundSetting } from "../desktop/bridge.ts";
import { coreUpdateSetting } from "../desktop/core-update-setting.ts";
import { desktopAutoInstallSetting, desktopUpdateSetting } from "../desktop/update-setting.ts";
import { install, isIos, useInstallOffer } from "../device/install.ts";
import { keepAwakeStore, screenWakeLock, useKeepAwake } from "../device/keep-awake.ts";
import { nativeSurfacesStore, useNativeSurfaces } from "../dsp/native-surfaces.ts";
import { useBrowserMembership } from "../mesh/membership-state.ts";
import { guideStore } from "../pair/first-run-guide.ts";
import { setEdgeProbe, useEdgeProbe } from "../pwa/edge-probe.ts";
import { trackOnboardingStep } from "../telemetry/track.ts";
import { usePendingUpdate } from "../update/update-store.ts";
import { AutoInstallRow } from "./auto-install-row.tsx";
import { BackgroundRow } from "./background-row.tsx";
import { BrowserInvite } from "./browser-invite.tsx";
import { CoreUpdateRow } from "./core-update-row.tsx";
import { SectionHeader, SettingsCard } from "./settings-layout.tsx";
import { StorageRow } from "./storage-row.tsx";
import { UpdateChannelRow } from "./update-channel-row.tsx";
import { UpdateRow } from "./update-row.tsx";

/** The bundle this app runs: its version and, for a deployed build, its commit, so a Home Screen app can be told apart. */
function buildStamp(tr: ReturnType<typeof useT>): string {
  const sha = String(import.meta.env["VITE_BUILD_SHA"] ?? "");
  const version = String(import.meta.env["VITE_BUILD_VERSION"] ?? "");
  return sha === "" ? tr("Doriterm {version}, local build", { version }) : `Doriterm ${version} (${sha.slice(0, 7)})`;
}

/**
 * Settings > General: Language (real-time switch), Device behavior (screen wake lock, desktop background mode,
 * PWA install, storage persistence), and Updates & About (desktop channel, pending update, version, guide, diagnostics).
 */
export function GeneralSection() {
  const tr = useT();
  const preference = useLocalePreference();
  const keepAwake = useKeepAwake();
  const nativeSurfaces = useNativeSurfaces();
  const offer = useInstallOffer();
  const mesh = useBrowserMembership();
  const update = usePendingUpdate();
  const [background] = useState(() => desktopBackgroundSetting());
  const [updates] = useState(() => desktopUpdateSetting());
  const [autoInstall] = useState(() => desktopAutoInstallSetting());
  const [coreUpdates] = useState(() => coreUpdateSetting());
  const edgeProbe = useEdgeProbe();
  const offered = offer !== null;

  useEffect(() => {
    if (offered) trackOnboardingStep("install_offer_shown");
  }, [offered]);

  const localeOptions = [
    { value: "system", label: tr("System") },
    { value: "zh-CN", label: "简体中文" },
    { value: "en", label: "English" },
  ] as const satisfies readonly { value: LocalePreference; label: string }[];

  const wakeSupported = screenWakeLock() !== null;

  return (
    <>
      <section className="flex flex-col">
        <SectionHeader title={tr("Language")} />
        <SettingsCard>
          <SettingRow
            id="setting-language"
            title={tr("Language")}
            description={tr("Choose the interface language. System follows your browser or operating system.")}
            control={
              <SegmentedControl<LocalePreference>
                label={tr("Language")}
                options={localeOptions}
                value={preference}
                onValueChange={(next) => void setLocalePreference(next)}
              />
            }
          />
        </SettingsCard>
      </section>

      <section className="flex flex-col">
        <SectionHeader title={tr("Device behavior")} />
        <SettingsCard>
          {wakeSupported ? (
            <SettingRow
              id="keep-awake"
              inline
              title={tr("Keep the screen awake")}
              description={tr("While a terminal is on screen. Released when you switch away.")}
              control={
                <Switch
                  aria-label={tr("Keep the screen awake")}
                  checked={keepAwake}
                  onCheckedChange={(checked) => keepAwakeStore.set(checked)}
                />
              }
            />
          ) : null}
          {background === null ? null : <BackgroundRow setting={background} />}
          <SettingRow
            id="setting-native-surfaces"
            inline
            title={tr("Draw omo natively")}
            description={tr(
              "Shows omo's conversation as native text and panels instead of terminal cells. Takes effect the next time omo starts.",
            )}
            control={
              <Switch
                aria-label={tr("Draw omo natively")}
                checked={nativeSurfaces}
                onCheckedChange={(checked) => nativeSurfacesStore.set(checked)}
              />
            }
          />
          {offer?.kind === "prompt" ? (
            <SettingRow
              id="setting-install"
              inline
              title={tr("Install Doriterm")}
              description={tr("Opens in its own window, from the Dock or the home screen.")}
              control={
                <Button
                  onClick={() =>
                    void install(offer.prompt).then(
                      (accepted) => accepted && trackOnboardingStep("install_offer_accepted"),
                    )
                  }
                >
                  {tr("Install")}
                </Button>
              }
            />
          ) : offer?.kind === "ios" && mesh.phase === "joined" ? (
            <BrowserInvite />
          ) : offer?.kind === "ios" ? (
            <SettingRow
              id="setting-install"
              title={tr("Add to Home Screen")}
              description={tr(
                "In Safari, tap Share, then Add to Home Screen. Doriterm then opens in its own window and pairs once as a device of its own: iOS keeps a Home Screen app's storage apart from Safari's.",
              )}
              control={null}
            />
          ) : null}
          <StorageRow />
        </SettingsCard>
      </section>

      <section className="flex flex-col">
        <SectionHeader title={tr("Updates & About")} />
        <SettingsCard>
          {updates === null ? null : <UpdateChannelRow setting={updates} />}
          {autoInstall === null ? null : <AutoInstallRow setting={autoInstall} />}
          {coreUpdates === null ? null : <CoreUpdateRow setting={coreUpdates} />}
          {update === null ? null : <UpdateRow update={update} />}
          <SettingRow id="setting-build" title={tr("Build")} description={buildStamp(tr)} control={null} />
          <SettingRow
            id="setting-guide"
            inline
            title={tr("Getting started")}
            description={tr("The first-run steps: start an agent and find it in the agents list.")}
            control={
              <Button render={<Link to="/" />} onClick={() => guideStore.start()}>
                {tr("Show again")}
              </Button>
            }
          />
          <SettingRow
            id="setting-timings"
            inline
            title={tr("Timings on this device")}
            description={tr(
              "How long taps, terminals and loads took here, by build, to copy into a report. Kept on this device only.",
            )}
            control={<Button render={<Link to="/perf" />}>{tr("Open")}</Button>}
          />
          {/* The top-edge readout (#2867), reachable from a Home Screen app, which has no address bar for ?edgeprobe=1. */}
          {!isIos() ? null : (
            <SettingRow
              id="setting-edge-probe"
              inline
              title={tr("Show the top-edge readout")}
              description={tr(
                "A line at the bottom of the screen that says what iOS finds at the top edge, for a screenshot when the top of the app looks blurred.",
              )}
              control={
                <Switch
                  aria-label={tr("Show the top-edge readout")}
                  checked={edgeProbe}
                  onCheckedChange={(on) => setEdgeProbe(on)}
                />
              }
            />
          )}
        </SettingsCard>
      </section>
    </>
  );
}
