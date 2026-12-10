import { Button, Notice, useT } from "@doriface/ui";
import { useEffect, useState } from "react";
import type { PairingOffer } from "./fragment.ts";
import { JoinEntry } from "./join-entry.tsx";
import { loadJoinAnchor } from "./join-anchor.ts";
import { LocaleToggle } from "./locale-toggle.tsx";
import { MeshInvite } from "./mesh-invite.tsx";
import { VerifyStep } from "./verify-step.tsx";

export function JoinLanding() {
  const t = useT();
  const [offer, setOffer] = useState<PairingOffer>();
  const [resuming, setResuming] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    void loadJoinAnchor().then(
      (anchor) => {
        if (live) setResuming(anchor !== undefined);
        return undefined;
      },
      (cause: unknown) => {
        if (live) setError(cause instanceof Error ? cause.message : String(cause));
        return undefined;
      },
    );
    return () => {
      live = false;
    };
  }, []);
  const content =
    error !== undefined ? (
      <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-5 px-6 py-10">
        <Notice title={t("Not joined")}>{error}</Notice>
        <Button onClick={() => setError(undefined)}>{t("Join again")}</Button>
      </main>
    ) : resuming ? (
      <MeshInvite />
    ) : offer !== undefined ? (
      offer.target === "mesh" ? (
        <MeshInvite offer={offer} />
      ) : (
        <VerifyStep offer={offer} />
      )
    ) : (
      <JoinEntry onOffer={setOffer} />
    );
  return (
    <>
      <LocaleToggle />
      {content}
    </>
  );
}
