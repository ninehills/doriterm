import type { ReactNode } from "react";
import { PhoneModeBar } from "../loomr/loomr-mode-switch.tsx";

/**
 * The header every root tab of the phone shares (Agents, Spaces, Devices): the section's large title on the leading
 * edge and its round actions at the end, so switching tabs never moves the title or the controls (audit F3, F4).
 */
export function PhoneRootHeader({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <header
      data-titlebar
      data-phone-top
      className="shrink-0 bg-sidebar pt-(--safe-top) pr-2.5 pl-[var(--titlebar-inset-start,1rem)]"
    >
      <PhoneModeBar />
      <div className="flex h-14 items-center gap-2 pr-1.5">
        <h1 className="min-w-0 flex-1 truncate text-2xl font-bold tracking-tight text-foreground">{title}</h1>
        {children}
      </div>
    </header>
  );
}
