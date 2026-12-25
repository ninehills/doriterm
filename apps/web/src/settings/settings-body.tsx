import { cn, useT } from "@doriface/ui";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useBrowserMembership } from "../mesh/membership-state.ts";
import { AppearanceSection } from "./appearance-section.tsx";
import { ConnectionSection } from "./connection-section.tsx";
import { DevicesSection } from "./devices-section.tsx";
import { GeneralSection } from "./general-section.tsx";
import { KeybindingsSection } from "./keybindings-section.tsx";
import { KeyboardSection } from "./keyboard-section.tsx";
import { LinksSection } from "./links-section.tsx";
import { MachinesSection } from "./machines-section.tsx";
import { MeshSection } from "./mesh-section.tsx";
import { NotificationsSection } from "./notifications-section.tsx";
import { PairSection } from "./pair-section.tsx";
import { PrivacySection } from "./privacy-section.tsx";
import { RelayUsageSection } from "./relay-usage-section.tsx";
import { McpPage } from "./remote-mcp-section.tsx";
import { captionClass } from "./row-classes.ts";
import { SectionHeader, SettingsCard } from "./settings-layout.tsx";
import { CONNECT_GROUP, type SectionId } from "./settings-sections.tsx";
import { TerminalSection } from "./terminal-section.tsx";
import { VoiceSection } from "./voice-section.tsx";

/**
 * One group of a section: its caption, then its rows on a card. A group named as its section (`named`) has no caption on
 * a phone, whose page already has that name as its title (`h1`): one heading, not two of the same name.
 */
export function Group({
  title,
  id,
  named = false,
  children,
}: {
  readonly title: string;
  readonly id?: string;
  readonly named?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col">
      <div className={cn(named && "max-md:hidden")}>
        <SectionHeader title={title} {...(id === undefined ? {} : { id })} />
      </div>
      <SettingsCard>{children}</SettingsCard>
    </section>
  );
}

/** One sentence under the title, in the words the navigation uses: what this screen is about and nothing else. */
function Lead({ children }: { readonly children: ReactNode }) {
  return (
    <p className="max-w-measure px-(--settings-caption-inset) text-(length:--settings-row-detail) leading-5 text-pretty text-muted-foreground">
      {children}
    </p>
  );
}

/** Collapsible CLI commands block on Machines; opens automatically when linked via #connect, #pair, or #connect-a-machine. */
export function FromTerminalDetails({ defaultOpen }: { readonly defaultOpen: boolean }) {
  const tr = useT();
  return (
    <details id={CONNECT_GROUP} open={defaultOpen} className="group flex flex-col">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden
          className="mb-2 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
        />
        <h2 className={cn(captionClass, "px-0")}>{tr("From a terminal")}</h2>
      </summary>
      <SettingsCard>
        <p className="py-3 text-(length:--settings-row-detail) leading-5 text-pretty text-muted-foreground">
          {tr(
            "Connect a device does this for you. By hand, one command on this host opens an invite, and the other computer joins with it; a join that asks waits for your approval under In your mesh.",
          )}
        </p>
        <PairSection />
      </SettingsCard>
    </details>
  );
}

/** The groups of one section, as both the phone's section page and the wide layout's form draw them. */
export function SectionBody({
  section,
  joinedBrowser,
  expandConnect = false,
}: {
  readonly section: SectionId;
  readonly joinedBrowser: boolean;
  readonly expandConnect?: boolean;
}) {
  const tr = useT();
  const mesh = useBrowserMembership();
  const hasMembershipView = mesh.phase !== "empty";

  switch (section) {
    case "general":
      return <GeneralSection />;
    case "device":
      return (
        <>
          {joinedBrowser ? (
            <Lead>{tr("This browser is a member of the mesh. Each machine has its own connection.")}</Lead>
          ) : (
            <Lead>
              {tr(
                "This app talks to one host: the computer that runs your terminals. Here is which host it reaches, whether it is there now, paired devices, and under Advanced connection the route this app takes to that host. The defaults work for everyone; change them only for a self-hosted relay or a development host.",
              )}
            </Lead>
          )}
          <Group title={joinedBrowser ? tr("This member") : tr("Host")}>
            <DevicesSection />
          </Group>
          {!joinedBrowser ? (
            <Group title={tr("Advanced connection")}>
              <ConnectionSection />
            </Group>
          ) : null}
        </>
      );
    case "machines":
      return (
        <>
          {joinedBrowser ? (
            <Lead>{tr("These are the machines in your mesh. Each row shows this browser's own connection.")}</Lead>
          ) : (
            <Lead>
              {tr(
                "These are the computers in your mesh that this host reaches. Connecting a machine joins it to your mesh.",
              )}
            </Lead>
          )}
          <Group title={tr("Machines")} named>
            <MachinesSection />
            {/* What a row's state means sits under the rows, where a reader meets it: on a phone the list leads (#1007). */}
            {!joinedBrowser ? (
              <p className="max-w-measure py-3 text-(length:--settings-row-detail) leading-5 text-pretty text-muted-foreground">
                {tr(
                  "A machine that answers reads Connected, one still being dialled reads Connecting, and one that needs a login says so; when a machine is offline the row says when it was last seen and, where the host knows a cause, what it is.",
                )}
              </p>
            ) : null}
          </Group>
          {/* Pending approvals, banners, browser members (when not already in MembershipMachines), without duplicating machine rows. */}
          <Group title={tr("In your mesh")}>
            <MeshSection attentionOnly={joinedBrowser || hasMembershipView} deduplicateMachines />
          </Group>
          {/* Connect a device (above, under the rows) is the way in; manual CLI steps are tucked in a collapsible details block. */}
          <FromTerminalDetails defaultOpen={expandConnect} />
          {!joinedBrowser ? (
            <Group title={tr("Relay usage")}>
              <RelayUsageSection />
            </Group>
          ) : null}
        </>
      );
    case "mcp":
      return <McpPage joinedBrowser={joinedBrowser} />;
    case "terminal":
      return (
        <Group title={tr("Terminal")} named>
          <TerminalSection />
        </Group>
      );
    case "keyboard":
      // The section draws its own heading, because the heading row carries Edit and Done.
      return <KeyboardSection />;
    case "links":
      return (
        <Group title={tr("Links")} named>
          <LinksSection />
        </Group>
      );
    case "notifications":
      return (
        <Group title={tr("Notifications")} named>
          <NotificationsSection />
        </Group>
      );
    case "privacy":
      return <PrivacySection />;
    case "appearance":
      return (
        <Group title={tr("Appearance")} named>
          <AppearanceSection />
        </Group>
      );
    case "keybindings":
      return (
        <Group title={tr("Keybindings")} named>
          <KeybindingsSection />
        </Group>
      );
    case "voice":
      // The section draws its own captions and groups, as mockup P6 lays them out.
      return <VoiceSection />;
  }
}
