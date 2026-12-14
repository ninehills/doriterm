import { Button, Dialog, Field, Fingerprint, Input, Notice, QrCode, useT } from "@doriface/ui";
import { useEffect, useMemo, useState } from "react";
import { desktopPairOffer, type DesktopPairAnswer, type PairOfferRequest } from "../desktop/pair-bridge.ts";
import { qrModules } from "../pair/qr.ts";
import { useNow } from "../workspace/use-now.ts";
import {
  expiryLine,
  linkOpens,
  offerCode,
  pairDeviceView,
  qrLink,
  slotNote,
  type PairDeviceView,
} from "./pair-device.ts";

/** How often the dialog asks the host what stands while an offer is live. */
const POLL_MS = 1_000;

export interface PairDeviceDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** The shell's pairing offer; undefined asks the desktop bridge, null means this build has none. */
  readonly pair?: ((request: PairOfferRequest) => Promise<DesktopPairAnswer>) | null;
}

/**
 * Offers this computer to another device: the host's code, QR code, link, fingerprint and expiry, then the device that
 * used it. Every answer comes from the shell, which asks the running doriface-host over its token-guarded loopback.
 */
export function PairDeviceDialog({ open, onClose, pair }: PairDeviceDialogProps) {
  const tr = useT();
  const ask = useMemo(() => (pair === undefined ? desktopPairOffer() : pair), [pair]);
  const [answer, setAnswer] = useState<DesktopPairAnswer | null>(null);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  // Only a live offer reads the clock (its expiry), so a closed dialog runs no timer (R3 C5).
  const now = useNow(POLL_MS, open && answer?.state === "pending");
  const view: PairDeviceView =
    ask === null
      ? { kind: "unavailable", reason: tr("This build has no way to ask this computer's host for an offer.") }
      : pairDeviceView(answer, now);
  const scanned = view.kind === "offer" ? qrLink(view.offer) : null;
  const modules = useMemo(() => (scanned === null ? null : qrModules(scanned)), [scanned]);

  useEffect(() => {
    if (!open || ask === null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (request: PairOfferRequest): Promise<void> => {
      if (cancelled) return;
      try {
        const next = await ask(request);
        if (cancelled) return;
        setAnswer(next);
        setBusy(false);
        if (next.state === "pending" && Date.now() < next.offer.expiresAt) {
          timer = setTimeout(() => void poll("state"), POLL_MS);
        }
      } catch (error) {
        if (cancelled) return;
        setBusy(false);
        setAnswer({ state: "unavailable", reason: error instanceof Error ? error.message : String(error) });
      }
    };
    setBusy(true);
    void poll("open");
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [open, ask, round]);

  const again = (): void => {
    setCopied(false);
    setAnswer(null);
    setRound((value) => value + 1);
  };

  const copy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={tr("Pair a device")}
      description={tr("The device you pair reaches this computer's terminals through the relay, end to end encrypted.")}
      className="w-[min(30rem,calc(100%-2rem))]"
      actions={actionsFor(view.kind, { onClose, again, busy, tr })}
    >
      {view.kind === "asking" ? (
        <p className="text-prose text-muted-foreground">{tr("Asking this computer's host for a code…")}</p>
      ) : view.kind === "offer" ? (
        <div className="flex flex-col gap-4">
          {modules === null ? null : (
            <QrCode
              modules={modules}
              label={tr("QR code for this computer's pairing link")}
              className="mx-auto w-44 border border-border p-1"
            />
          )}
          <p data-pair-code className="text-center font-mono text-2xl tracking-[0.25em] text-foreground">
            {offerCode(view.offer)}
          </p>
          <Field label={tr("Pairing link")} htmlFor="pair-link" hint={linkOpens(view.offer.opens)}>
            <div className="flex items-start gap-2">
              <Input
                id="pair-link"
                mono
                readOnly
                value={view.offer.link}
                className="text-xs"
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button variant="secondary" onClick={() => void copy(view.offer.link)}>
                {copied ? tr("Copied") : tr("Copy")}
              </Button>
            </div>
          </Field>
          <div className="rounded-lg bg-raised p-4">
            <Fingerprint
              label={tr("This computer's key (SHA-256)")}
              value={view.offer.fingerprint.replaceAll(" ", "")}
            />
            <p className="mt-2 text-prose text-pretty text-muted-foreground">
              {tr("The other device shows the same groups before it pairs.")}
            </p>
          </div>
          {slotNote(view.offer) === undefined ? null : (
            <p className="text-prose text-pretty text-muted-foreground">{slotNote(view.offer)}</p>
          )}
          <p className="text-prose text-muted-foreground">{expiryLine(view.offer, now)}</p>
        </div>
      ) : view.kind === "paired" ? (
        view.device === null ? (
          <Notice title={tr("Paired")} tone="info">
            {tr("The device can open this computer's terminals now.")}
          </Notice>
        ) : (
          <Notice title={tr("Paired with {name}", { name: view.device.name })} tone="info">
            {tr("Device {id}. It can open this computer's terminals now.", { id: view.device.id })}
          </Notice>
        )
      ) : view.kind === "approval" ? (
        <Notice tone="info" title={tr("Waiting for your approval")}>
          {tr("The device that used this offer asks to pair. Approve it in Settings, under Machines.")}
        </Notice>
      ) : view.kind === "expired" ? (
        <Notice tone="warning" title={tr("This offer has expired")}>
          {tr("Open a new one to pair a device.")}
        </Notice>
      ) : (
        <Notice tone="error" title={tr("This computer's host did not answer")}>
          {view.reason}
        </Notice>
      )}
    </Dialog>
  );
}

function actionsFor(
  kind: ReturnType<typeof pairDeviceView>["kind"],
  {
    onClose,
    again,
    busy,
    tr,
  }: {
    readonly onClose: () => void;
    readonly again: () => void;
    readonly busy: boolean;
    readonly tr: ReturnType<typeof useT>;
  },
) {
  const done = (
    <Button variant="primary" onClick={onClose}>
      {tr("Done")}
    </Button>
  );
  if (kind === "offer" || kind === "paired") {
    return (
      <>
        <Button variant="secondary" loading={busy} onClick={again}>
          {kind === "paired" ? tr("Pair another device") : tr("New code")}
        </Button>
        {done}
      </>
    );
  }
  if (kind === "expired" || kind === "unavailable") {
    return (
      <>
        <Button variant="ghost" onClick={onClose}>
          {tr("Done")}
        </Button>
        <Button variant="primary" loading={busy} onClick={again}>
          {tr("Try again")}
        </Button>
      </>
    );
  }
  return done;
}
