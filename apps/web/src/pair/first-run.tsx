import { Button, EmptyState, useT } from "@doriface/ui";
import { Link } from "@tanstack/react-router";
import { Monitor } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { connectionStore } from "../connection/store.ts";
import { desktopBridge, type DesktopBridge, type HostStartFailure } from "../desktop/bridge.ts";
import { startFailure, startThisComputer } from "../desktop/local-host.ts";
import { trackHostStart, trackOnboardingStep } from "../telemetry/track.ts";
import { QuietBusy } from "../terminal/quiet-busy.tsx";
import { HostStartNotice } from "./host-start-notice.tsx";
import { LocaleToggle } from "./locale-toggle.tsx";

const JoinLanding = lazy(() => import("./join-landing.tsx").then((module) => ({ default: module.JoinLanding })));

/** Pairing reaches the relay, so offline it is shown, disabled, with why; nothing else here needs a network. */
const PAIR_NEEDS_NETWORK = "Pairing a host needs a network.";

function PairAHost({
  offline,
  primary,
  label,
}: {
  readonly offline: boolean;
  readonly primary: boolean;
  readonly label?: string;
}) {
  const t = useT();
  const text = label ?? t("Pair a host");
  if (offline) {
    return (
      <Button size="lg" disabled aria-describedby="pair-offline">
        {text}
      </Button>
    );
  }
  return (
    <Button
      variant={primary ? "primary" : undefined}
      size="lg"
      render={<Link to="/pair" />}
      onClick={() => trackOnboardingStep("pair_a_host_chosen")}
    >
      {text}
    </Button>
  );
}

/** First-run host setup in the desktop app, rendered synchronously when a desktop bridge is present. */
function LocalFirstRun({ bridge, offline }: { readonly bridge: DesktopBridge; readonly offline: boolean }) {
  const t = useT();
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<HostStartFailure | null>(null);
  const attempts = useRef(0);
  // The notice stays up while a retry runs, so its Retry button shows the attempt instead of vanishing.
  const start = (): void => {
    attempts.current += 1;
    const attempt = attempts.current;
    if (attempt === 1) trackOnboardingStep("use_this_computer_chosen");
    const startedAt = performance.now();
    setStarting(true);
    startThisComputer(bridge, connectionStore).then(
      () => trackHostStart(null, performance.now() - startedAt, attempt),
      (cause: unknown) => {
        const why = startFailure(cause);
        trackHostStart(why.code, performance.now() - startedAt, attempt);
        setStarting(false);
        setFailure(why);
      },
    );
  };
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-4 py-10 md:px-6">
      <LocaleToggle />
      <EmptyState
        icon={<Monitor />}
        title={t("Use this computer or pair a host")}
        description={t(
          "Doriterm can run the terminals and agents on this computer, or show the ones on another computer you pair.",
        )}
        actions={
          <>
            <Button variant="primary" size="lg" loading={starting} onClick={start}>
              {t("Use this computer")}
            </Button>
            <PairAHost offline={offline} primary={false} />
          </>
        }
      />
      {offline ? (
        <p id="pair-offline" className="text-prose text-muted-foreground">
          {t(PAIR_NEEDS_NETWORK)}
        </p>
      ) : null}
      {failure === null ? null : <HostStartNotice failure={failure} retrying={starting} onRetry={start} />}
    </main>
  );
}

/**
 * No host yet: in the desktop app, start one here (this computer needs no network, so being offline changes nothing);
 * elsewhere, the command that starts pairing, which does need a network, so an offline device says so above it.
 */
export function FirstRun({ offline = false }: { readonly offline?: boolean }) {
  const t = useT();
  useEffect(() => trackOnboardingStep("entry_shown"), []);
  const bridge = desktopBridge();
  if (bridge !== null) return <LocalFirstRun bridge={bridge} offline={offline} />;
  return (
    <Suspense
      fallback={<QuietBusy label={t("Opening setup")} text={t("Opening setup…")} className="h-dvh bg-background" />}
    >
      <JoinLanding />
    </Suspense>
  );
}
