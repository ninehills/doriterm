import { Button } from "@doriface/ui";
import { useState } from "react";
import { WEB_ORIGINS } from "../config/origin.ts";

export function installHostCommand(origin: string = WEB_ORIGINS.getOrigin): string {
  return `curl -fsSL ${origin} | sh`;
}

export function InstallGuideCard({ origin = WEB_ORIGINS.getOrigin }: { readonly origin?: string }) {
  const command = installHostCommand(origin);
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    void navigator.clipboard.writeText(command).then(
      () => setCopied(true),
      () => undefined,
    );
  };
  return (
    <section
      aria-label="Quick host install"
      data-slot="install-guide-card"
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-semibold text-foreground">Connect a machine in one command</h2>
        <a
          href="/get"
          className="text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          Download &amp; install guide
        </a>
      </div>
      <div className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2">
        <code className="min-w-0 flex-1 overflow-x-auto font-mono text-sm whitespace-nowrap text-foreground select-all">
          {command}
        </code>
        <Button type="button" size="sm" variant="secondary" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <ol className="flex flex-col gap-1 text-xs leading-5 text-muted-foreground">
        <li>1. Run this command in a terminal on the computer or server to connect.</li>
        <li>2. Enter the 8-character pairing code below, or open the pairing link printed in the terminal.</li>
      </ol>
    </section>
  );
}
