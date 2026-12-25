import { Button, useT } from "@doriface/ui";
import { useState } from "react";
import { WEB_ORIGINS } from "../config/origin.ts";

const DESKTOP_DOWNLOADS = [
  { label: "macOS (Apple Silicon)", href: "/dl/mac-arm64.dmg" },
  { label: "macOS (Intel)", href: "/dl/mac-x64.dmg" },
  { label: "Linux (AppImage)", href: "/dl/linux-x64.AppImage" },
  { label: "Linux (.deb)", href: "/dl/linux-x64.deb" },
  { label: "Windows (x64)", href: "/dl/win-x64.exe" },
] as const;

const HOST_DOWNLOADS = [
  { label: "Linux x64", href: "/dl/host-linux-x64" },
  { label: "Linux ARM64", href: "/dl/host-linux-arm64" },
  { label: "macOS ARM64", href: "/dl/host-mac-arm64" },
  { label: "macOS Intel", href: "/dl/host-mac-x64" },
] as const;

export function installHostCommand(origin: string = WEB_ORIGINS.getOrigin): string {
  return `curl -fsSL ${origin} | sh`;
}

function DownloadLinksRow({
  label,
  links,
}: {
  readonly label: string;
  readonly links: readonly { readonly label: string; readonly href: string }[];
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="shrink-0 font-medium text-muted-foreground">{label}</span>
      {links.map((item) => (
        <a
          key={item.href}
          href={item.href}
          className="rounded border border-border bg-background px-2 py-0.5 font-medium text-foreground transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
        >
          {item.label}
        </a>
      ))}
    </div>
  );
}

export function InstallGuideCard({ origin = WEB_ORIGINS.getOrigin }: { readonly origin?: string }) {
  const t = useT();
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
      aria-label={t("Quick host install")}
      data-slot="install-guide-card"
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-semibold text-foreground">{t("No mesh yet? Set up your first machine")}</h2>
        <a
          href="/get"
          className="text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          {t("All downloads & checksums")}
        </a>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        {t("Only needed when installing Doriterm on a new computer or server.")}
      </p>
      <div className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2">
        <code
          data-selectable="all"
          className="min-w-0 flex-1 overflow-x-auto font-mono text-sm whitespace-nowrap text-foreground"
        >
          {command}
        </code>
        <Button type="button" size="sm" variant="secondary" onClick={copy}>
          {copied ? t("Copied") : t("Copy")}
        </Button>
      </div>
      <ol className="flex flex-col gap-1 text-xs leading-5 text-muted-foreground">
        <li>
          1. <span className="font-medium text-foreground">{t("First machine:")}</span>{" "}
          {t("run this command on the machine to set up (or open the Desktop app and choose")}{" "}
          <span className="font-medium text-foreground">{t("Use this computer")}</span>
          {t("), then enter its 8-character pairing code or link above.")}
        </li>
        <li>
          2. <span className="font-medium text-foreground">{t("Adding a machine to an existing mesh:")}</span>{" "}
          {t("run")} <code className="font-mono text-foreground">doriface-host mesh pair</code>{" "}
          {t("on an existing member and")}{" "}
          <code className="font-mono text-foreground">doriface-host mesh join &lt;link&gt;</code>{" "}
          {t("on the new machine.")}
        </li>
      </ol>
      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <DownloadLinksRow label={t("Desktop:")} links={DESKTOP_DOWNLOADS} />
        <DownloadLinksRow label={t("Host CLI:")} links={HOST_DOWNLOADS} />
      </div>
    </section>
  );
}
