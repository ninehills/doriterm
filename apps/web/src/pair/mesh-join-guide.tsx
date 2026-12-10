import { Button } from "@doriface/ui";
import { useState } from "react";

export const MESH_PAIR_COMMAND = "doriface-host mesh pair";

/** Explains how to get an invite from an existing mesh so browsers join as full mesh members instead of re-installing. */
export function MeshJoinGuide() {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    void navigator.clipboard.writeText(MESH_PAIR_COMMAND).then(
      () => setCopied(true),
      () => undefined,
    );
  };
  return (
    <section
      aria-label="Join an existing mesh"
      data-slot="mesh-join-guide"
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4"
    >
      <h2 className="text-sm font-semibold text-foreground">Already have a mesh? Get an invite</h2>
      <ul className="flex flex-col gap-2 text-xs leading-5 text-muted-foreground">
        <li>
          <span className="font-medium text-foreground">From Desktop or another joined device:</span> open{" "}
          <span className="font-medium text-foreground">Devices</span> (or{" "}
          <span className="font-medium text-foreground">Settings → Machines</span>) →{" "}
          <span className="font-medium text-foreground">Connect a device → Phone or browser</span>, then paste the link,
          enter the 8-character code, or scan the QR code below.
        </li>
        <li className="flex flex-col gap-1.5">
          <span>
            <span className="font-medium text-foreground">From a terminal on any machine in your mesh:</span> run this
            command and paste the printed link or 8-character code below:
          </span>
          <div className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-1.5">
            <code className="min-w-0 flex-1 overflow-x-auto font-mono text-xs whitespace-nowrap text-foreground select-all">
              {MESH_PAIR_COMMAND}
            </code>
            <Button type="button" size="sm" variant="secondary" onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </li>
      </ul>
      <p className="text-xs leading-5 text-muted-foreground">
        Use <code className="font-mono text-foreground">mesh pair</code> (not{" "}
        <code className="font-mono text-foreground">pair</code>) so this browser joins the whole mesh and reaches every
        machine.
      </p>
    </section>
  );
}
