import type { HcConnection } from "@doriface/client";
import { Button, Dialog, Notice, SettingRow, cn, fieldLabelClass, useT } from "@doriface/ui";
import { useLayoutEffect, useState } from "react";
import type { MemberEntry } from "../connection/mesh-connections.ts";
import { useMeshMembers } from "../connection/store.ts";
import { carryInvite } from "../pair/invite-handoff.ts";
import { useJoinOffer } from "../workspace/join-command.ts";
import { inviteSelection } from "./machine-choice.ts";
import { LeaveMeshDialog } from "./membership-device.tsx";
import { MeshBody } from "./mesh-section.tsx";

export function InviteMachineChoice({
  entries,
  selected,
  onSelect,
}: {
  readonly entries: readonly MemberEntry[];
  readonly selected: string;
  readonly onSelect: (hostId: string) => void;
}) {
  const tr = useT();
  const entry = entries.find((candidate) => candidate.target.hostId === selected);
  return (
    <div className="flex flex-col gap-2">
      <p>{tr("The invite is opened on {host}", { host: entry?.target.hostName ?? selected })}</p>
      <label className={cn("flex flex-col gap-1", fieldLabelClass)}>
        {tr("Machine that opens the invite")}
        <select
          className="h-(--control) rounded-md border border-border bg-background px-2 text-base text-foreground"
          value={selected}
          onChange={(event) => onSelect(event.target.value)}
        >
          {entries.map(({ target }) => (
            <option key={target.hostId} value={target.hostId}>
              {target.hostName || target.hostId}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function InviteAnswer({ connection }: { readonly connection: HcConnection }) {
  const tr = useT();
  const offer = useJoinOffer(connection, true, true);
  const [copied, setCopied] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  const [keep, setKeep] = useState(false);
  const copy = async (link: string): Promise<void> => {
    try {
      await carryInvite(link);
      setCopied(true);
      setFailure(undefined);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    }
  };
  if (offer.phase === "asking") return <p role="status">{tr("Opening the invite…")}</p>;
  if (offer.phase === "failed")
    return (
      <Notice title={tr("Could not open an invite")} tone="error">
        {offer.reason}
      </Notice>
    );
  if (offer.phase === "expired") return <Notice title={tr("This invite expired")}>{tr("Open another invite.")}</Notice>;
  if (offer.phase === "joined")
    return (
      <div className="flex flex-col gap-3">
        <p role="status">{tr("The home-screen app joined. Remove this tab from the mesh?")}</p>
        {!keep ? (
          <>
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => setLeaving(true)}>
                {tr("Remove")}
              </Button>
              <Button onClick={() => setKeep(true)}>{tr("Keep")}</Button>
            </div>
            <p className="text-prose text-muted-foreground">
              {tr("Keeping this tab leaves one more member key on this phone.")}
            </p>
            <LeaveMeshDialog open={leaving} close={() => setLeaving(false)} />
          </>
        ) : null}
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      <Button render={<a href={offer.link} target="_blank" rel="noreferrer" />}>{tr("Open invite")}</Button>
      <Button onClick={() => void copy(offer.link)}>{copied ? tr("Copied invite") : tr("Copy invite")}</Button>
      {failure === undefined ? null : (
        <Notice title={tr("Could not copy the invite")} tone="error">
          {failure}
        </Notice>
      )}
      <p>
        {tr(
          "Copy the invite, then in Safari tap Share and Add to Home Screen. Open the app and tap Paste invite. Switch back to Safari to compare and approve its code.",
        )}
      </p>
      <MeshBody connection={connection} attentionOnly />
    </div>
  );
}

/** The home-screen app joins as its own member: Safari's tab opens the invite and approves it (#2939: the only use left). */
export function BrowserInvite() {
  const tr = useT();
  const entries = useMeshMembers();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const { choices, selected } = inviteSelection(entries, chosen, open);
  const selectedId = selected?.target.hostId;
  // Once shown, a fallback owns the invite even if the former machine comes back.
  useLayoutEffect(() => {
    if (open && selectedId !== chosen) setChosen(selectedId);
  }, [open, selectedId, chosen]);
  const title = tr("Join in the home-screen app");
  return (
    <>
      <SettingRow
        id="setting-install"
        title={title}
        description={tr("The home-screen app joins as its own member, with its own keys.")}
        control={
          <Button
            disabled={choices.length === 0}
            onClick={() => {
              setChosen(selectedId);
              setOpen(true);
            }}
          >
            {title}
          </Button>
        }
      />
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        description={tr("A single-use invite, confirmed on both screens.")}
      >
        {open && selected !== undefined && selected.state.phase === "open" ? (
          <div className="flex flex-col gap-4">
            <InviteMachineChoice entries={choices} selected={selected.target.hostId} onSelect={setChosen} />
            <InviteAnswer key={selected.target.hostId} connection={selected.state.connection} />
          </div>
        ) : (
          <p>{tr("No machine is online to open an invite.")}</p>
        )}
      </Dialog>
    </>
  );
}
