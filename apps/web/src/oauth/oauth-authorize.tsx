import { checkName } from "@doriface/mesh";
import { Button, Field, Input, Notice, Spinner } from "@doriface/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { type ConnectionState, useConnection } from "../connection/store.ts";
import { docCallsOf, type DocCalls } from "../mesh/this-computer.ts";
import {
  approveViaConnectedHost,
  type ConnectedApprovalStage,
  createOAuthApi,
  DEVICE_NAME_HINT,
  initialDeviceName,
  type OAuthApi,
  type OAuthAuthorizeInfo,
  type OAuthDialResponse,
  type OAuthStatusResponse,
  parseOAuthInvite,
  PERMISSION_SUMMARY,
  pollAuthorizeStatus,
  redirectTargetLabel,
} from "./oauth-client.ts";

export type AuthorizePhase =
  | { readonly kind: "loading" }
  | { readonly kind: "invalid"; readonly error: string }
  | { readonly kind: "ready"; readonly info: OAuthAuthorizeInfo }
  | { readonly kind: "approving"; readonly info: OAuthAuthorizeInfo; readonly stage: ConnectedApprovalStage }
  | {
      readonly kind: "confirming";
      readonly info: OAuthAuthorizeInfo;
      readonly dial: OAuthDialResponse;
      readonly confirmingCode: boolean;
      readonly confirmed: boolean;
    }
  | { readonly kind: "denying"; readonly info: OAuthAuthorizeInfo }
  | { readonly kind: "redirecting"; readonly info: OAuthAuthorizeInfo; readonly redirectUrl: string }
  | { readonly kind: "failed"; readonly info: OAuthAuthorizeInfo; readonly title: string; readonly error: string };

export interface UseOAuthAuthorizeOptions {
  readonly search: string;
  readonly api: OAuthApi;
  readonly connection: ConnectionState;
  readonly docCalls?: DocCalls | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly onRedirect: (url: string) => void;
}

export interface OAuthAuthorizeController {
  readonly phase: AuthorizePhase;
  readonly paired: boolean;
  readonly deviceName: string;
  readonly deviceNameError: string | undefined;
  readonly inviteText: string;
  readonly inviteError: string | undefined;
  readonly dialing: boolean;
  readonly actionError: string | undefined;
  readonly setDeviceName: (value: string) => void;
  readonly setInviteText: (value: string) => void;
  readonly approveConnected: () => Promise<void>;
  readonly submitInvite: () => Promise<void>;
  readonly confirmCode: () => Promise<void>;
  readonly deny: () => Promise<void>;
  readonly retry: () => void;
}

const STAGE_LABEL: Readonly<Record<ConnectedApprovalStage, string>> = {
  offer: "Opening a one-time mesh invite…",
  dial: "Connecting MCP device to your mesh…",
  approve: "Approving device on your host…",
  finishing: "Finishing authorization…",
};

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function failureFromStatus(result: OAuthStatusResponse): { readonly title: string; readonly error: string } {
  if (result.status === "denied") {
    return {
      title: "Authorization denied",
      error: result.error ?? "The join request was denied on your machine. You can try again or deny access.",
    };
  }
  if (result.status === "expired") {
    return {
      title: "Authorization expired",
      error: result.error ?? "The invite or confirmation code expired. Request a fresh invite and try again.",
    };
  }
  return {
    title: "Authorization failed",
    error: result.error ?? "Could not finish authorizing this device. Try again.",
  };
}

/** Manages the dual-track OAuth 2.1 authorization flow (Track B connected mesh auto-approval and Track A invite/code). */
export function useOAuthAuthorize({
  search,
  api,
  connection,
  docCalls,
  pollIntervalMs,
  onRedirect,
}: UseOAuthAuthorizeOptions): OAuthAuthorizeController {
  const [phase, setPhase] = useState<AuthorizePhase>({ kind: "loading" });
  const [deviceName, setDeviceNameState] = useState("");
  const [inviteText, setInviteTextState] = useState("");
  const [inviteError, setInviteError] = useState<string | undefined>();
  const [dialing, setDialing] = useState(false);
  const [actionError, setActionError] = useState<string | undefined>();
  const activeOp = useRef<AbortController | null>(null);
  const phaseRef = useRef<AuthorizePhase>(phase);
  phaseRef.current = phase;

  const codeChallenge = new URLSearchParams(search).get("code_challenge") ?? "";
  const paired = docCalls !== undefined || connection.phase === "open";
  const resolveDocCalls = useCallback((): DocCalls | undefined => {
    if (docCalls !== undefined) return docCalls;
    return connection.phase === "open" ? docCallsOf(connection.connection) : undefined;
  }, [connection, docCalls]);

  useEffect(() => {
    const abort = new AbortController();
    setPhase({ kind: "loading" });
    setActionError(undefined);
    setInviteError(undefined);
    void (async () => {
      try {
        const result = await api.info(search, abort.signal);
        if (abort.signal.aborted) return;
        if (!result.ok) {
          setPhase({ kind: "invalid", error: result.error });
          return;
        }
        setDeviceNameState(initialDeviceName(result.info.suggestedDeviceName));
        setPhase({ kind: "ready", info: result.info });
      } catch (error) {
        if (abort.signal.aborted || isAbortError(error)) return;
        setPhase({
          kind: "invalid",
          error: error instanceof Error ? error.message : "Could not validate this authorization request.",
        });
      }
    })();
    return () => {
      abort.abort();
      activeOp.current?.abort();
    };
  }, [api, search]);

  const startOperation = (): AbortController => {
    activeOp.current?.abort();
    const next = new AbortController();
    activeOp.current = next;
    return next;
  };

  const finishStatus = useCallback(
    (info: OAuthAuthorizeInfo, result: OAuthStatusResponse): void => {
      if (result.status === "approved" && result.redirectUrl !== undefined && result.redirectUrl !== "") {
        setPhase({ kind: "redirecting", info, redirectUrl: result.redirectUrl });
        onRedirect(result.redirectUrl);
        return;
      }
      const { title, error } = failureFromStatus(result);
      setPhase({ kind: "failed", info, title, error });
    },
    [onRedirect],
  );

  const setDeviceName = useCallback((value: string) => {
    setDeviceNameState(value);
    setActionError(undefined);
  }, []);

  const setInviteText = useCallback((value: string) => {
    setInviteTextState(value);
    setInviteError(undefined);
    setActionError(undefined);
  }, []);

  const deviceNameError =
    deviceName === ""
      ? "Enter a device name."
      : checkName(deviceName)
        ? undefined
        : "Use 1-32 lowercase letters, digits, dots, underscores, or hyphens.";

  const approveConnected = useCallback(async (): Promise<void> => {
    const current = phaseRef.current;
    if (current.kind !== "ready" || !checkName(deviceName)) return;
    const calls = resolveDocCalls();
    if (calls === undefined) return;
    const abort = startOperation();
    setActionError(undefined);
    setPhase({ kind: "approving", info: current.info, stage: "offer" });
    try {
      const result = await approveViaConnectedHost(calls, api, {
        info: current.info,
        codeChallenge,
        deviceName,
        signal: abort.signal,
        pollIntervalMs,
        onStage: (stage) => {
          if (!abort.signal.aborted) setPhase({ kind: "approving", info: current.info, stage });
        },
      });
      if (abort.signal.aborted) return;
      finishStatus(current.info, result);
    } catch (error) {
      if (abort.signal.aborted || isAbortError(error)) return;
      setPhase({
        kind: "failed",
        info: current.info,
        title: "Authorization failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, [api, codeChallenge, deviceName, finishStatus, pollIntervalMs, resolveDocCalls]);

  const submitInvite = useCallback(async (): Promise<void> => {
    const current = phaseRef.current;
    if (current.kind !== "ready" || !checkName(deviceName)) return;
    const parsed = parseOAuthInvite(inviteText);
    if (!parsed.ok) {
      setInviteError(parsed.reason);
      return;
    }
    const abort = startOperation();
    setInviteError(undefined);
    setActionError(undefined);
    setDialing(true);
    let dial: OAuthDialResponse;
    try {
      dial = await api.dial(
        {
          clientId: current.info.clientId,
          redirectUri: current.info.redirectUri,
          codeChallenge,
          codeChallengeMethod: "S256",
          state: current.info.state,
          scope: current.info.scope,
          resource: current.info.resource,
          deviceName,
          invite: parsed.invite,
        },
        abort.signal,
      );
    } catch (error) {
      if (!abort.signal.aborted && !isAbortError(error)) {
        setActionError(error instanceof Error ? error.message : String(error));
      }
      setDialing(false);
      return;
    }
    if (abort.signal.aborted) return;
    setDialing(false);
    setPhase({
      kind: "confirming",
      info: current.info,
      dial,
      confirmingCode: false,
      confirmed: !dial.needsConfirm,
    });
    void (async () => {
      try {
        const result = await pollAuthorizeStatus(api, dial.sessionId, {
          signal: abort.signal,
          ...(pollIntervalMs === undefined ? {} : { intervalMs: pollIntervalMs }),
        });
        if (!abort.signal.aborted) finishStatus(current.info, result);
      } catch (error) {
        if (abort.signal.aborted || isAbortError(error)) return;
        setPhase({
          kind: "failed",
          info: current.info,
          title: "Authorization failed",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  }, [api, codeChallenge, deviceName, finishStatus, inviteText, pollIntervalMs]);

  const confirmCode = useCallback(async (): Promise<void> => {
    const current = phaseRef.current;
    if (current.kind !== "confirming" || current.confirmed || current.confirmingCode) return;
    const signal = activeOp.current?.signal;
    setActionError(undefined);
    setPhase({ ...current, confirmingCode: true });
    try {
      await api.confirm(current.dial.sessionId, signal);
      if (signal?.aborted) return;
      setPhase((latest) =>
        latest.kind === "confirming" && latest.dial.sessionId === current.dial.sessionId
          ? { ...latest, confirmingCode: false, confirmed: true }
          : latest,
      );
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) return;
      setActionError(error instanceof Error ? error.message : String(error));
      setPhase((latest) =>
        latest.kind === "confirming" && latest.dial.sessionId === current.dial.sessionId
          ? { ...latest, confirmingCode: false }
          : latest,
      );
    }
  }, [api]);

  const deny = useCallback(async (): Promise<void> => {
    const current = phaseRef.current;
    if (
      current.kind === "loading" ||
      current.kind === "invalid" ||
      current.kind === "denying" ||
      current.kind === "redirecting"
    ) {
      return;
    }
    const sessionId = current.kind === "confirming" ? current.dial.sessionId : undefined;
    const abort = startOperation();
    setActionError(undefined);
    setPhase({ kind: "denying", info: current.info });
    try {
      const { redirectUrl } = await api.deny(
        {
          clientId: current.info.clientId,
          redirectUri: current.info.redirectUri,
          state: current.info.state,
          ...(sessionId === undefined ? {} : { sessionId }),
        },
        abort.signal,
      );
      if (abort.signal.aborted) return;
      setPhase({ kind: "redirecting", info: current.info, redirectUrl });
      onRedirect(redirectUrl);
    } catch (error) {
      if (abort.signal.aborted || isAbortError(error)) return;
      setPhase({
        kind: "failed",
        info: current.info,
        title: "Could not deny authorization",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, [api, onRedirect]);

  const retry = useCallback(() => {
    const current = phaseRef.current;
    if (current.kind !== "failed") return;
    activeOp.current?.abort();
    setInviteTextState("");
    setInviteError(undefined);
    setActionError(undefined);
    setPhase({ kind: "ready", info: current.info });
  }, []);

  return {
    phase,
    paired,
    deviceName,
    deviceNameError,
    inviteText,
    inviteError,
    dialing,
    actionError,
    setDeviceName,
    setInviteText,
    approveConnected,
    submitInvite,
    confirmCode,
    deny,
    retry,
  };
}

function RequestHeader({ info }: { readonly info: OAuthAuthorizeInfo }) {
  return (
    <header className="flex flex-col gap-1.5">
      <h1 className="text-2xl font-semibold text-balance text-foreground">{`Authorize ${info.clientName}`}</h1>
      <p className="text-sm text-muted-foreground">{`Redirects back to ${redirectTargetLabel(info.redirectUri)}`}</p>
    </header>
  );
}

function PermissionSummary() {
  return (
    <section aria-label="Permissions" className="rounded-lg border border-border bg-raised p-4">
      <p className="max-w-measure text-prose text-foreground">{PERMISSION_SUMMARY}</p>
    </section>
  );
}

export function OAuthAuthorizeView({ controller }: { readonly controller: OAuthAuthorizeController }) {
  const { phase, paired, deviceName, deviceNameError, inviteText, inviteError, dialing, actionError } = controller;

  if (phase.kind === "loading") {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col items-center justify-center gap-3 px-4 py-10 md:px-6">
        <Spinner />
        <p className="text-base text-muted-foreground">Checking authorization request…</p>
      </main>
    );
  }

  if (phase.kind === "invalid") {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col justify-center gap-5 px-4 py-10 md:px-6">
        <h1 className="text-2xl font-semibold text-balance text-foreground">Authorization request invalid</h1>
        <Notice tone="error" title="Cannot authorize this request">
          {phase.error}
        </Notice>
      </main>
    );
  }

  if (phase.kind === "denying" || phase.kind === "redirecting") {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col items-center justify-center gap-3 px-4 py-10 md:px-6">
        <Spinner />
        <p className="text-base text-muted-foreground">
          {phase.kind === "denying"
            ? "Cancelling authorization…"
            : `Returning to ${redirectTargetLabel(phase.info.redirectUri)}…`}
        </p>
      </main>
    );
  }

  if (phase.kind === "approving") {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col justify-center gap-5 px-4 py-10 md:px-6">
        <RequestHeader info={phase.info} />
        <div className="flex items-center gap-3 rounded-lg border border-border bg-raised p-4">
          <Spinner />
          <p className="text-prose text-foreground">{STAGE_LABEL[phase.stage]}</p>
        </div>
        <Button variant="ghost" size="lg" onClick={() => void controller.deny()}>
          Deny
        </Button>
      </main>
    );
  }

  if (phase.kind === "confirming") {
    const { dial, confirmed, confirmingCode } = phase;
    const where = dial.inviter !== "" ? dial.inviter : "Doriterm Desktop";
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col justify-center gap-5 px-4 py-10 md:px-6">
        <RequestHeader info={phase.info} />
        <p
          aria-label="Join code"
          className="rounded-lg bg-raised py-5 text-center font-mono text-4xl font-semibold tracking-widest text-foreground tabular-nums"
        >
          {dial.code}
        </p>
        <p className="max-w-measure text-base text-muted-foreground">
          {`Verify this 6-digit code matches the popup on ${where}, then click Approve in Doriterm Desktop.`}
        </p>
        {actionError === undefined ? null : (
          <Notice tone="error" title="Could not confirm code">
            {actionError}
          </Notice>
        )}
        {confirmed ? (
          <div className="flex items-center gap-3 rounded-lg border border-border bg-raised p-4">
            <Spinner />
            <p className="text-prose text-muted-foreground">Waiting for approval in Doriterm Desktop…</p>
          </div>
        ) : (
          <Button variant="primary" size="lg" loading={confirmingCode} onClick={() => void controller.confirmCode()}>
            Code matches
          </Button>
        )}
        <Button variant="ghost" size="lg" onClick={() => void controller.deny()}>
          Deny
        </Button>
      </main>
    );
  }

  if (phase.kind === "failed") {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col justify-center gap-5 px-4 py-10 md:px-6">
        <RequestHeader info={phase.info} />
        <Notice tone="error" title={phase.title}>
          {phase.error}
        </Notice>
        <div className="flex flex-col gap-2">
          <Button variant="primary" size="lg" onClick={controller.retry}>
            Try again
          </Button>
          <Button variant="ghost" size="lg" onClick={() => void controller.deny()}>
            Deny
          </Button>
        </div>
      </main>
    );
  }

  const nameValid = deviceNameError === undefined;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col justify-center gap-5 px-4 py-10 md:px-6">
      <RequestHeader info={phase.info} />
      <PermissionSummary />
      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void (paired ? controller.approveConnected() : controller.submitInvite());
        }}
      >
        <Field label="Device name" htmlFor="oauth-device-name" hint={DEVICE_NAME_HINT} error={deviceNameError}>
          <Input
            id="oauth-device-name"
            className="min-h-11"
            value={deviceName}
            maxLength={32}
            autoComplete="off"
            spellCheck={false}
            onValueChange={controller.setDeviceName}
          />
        </Field>
        {paired ? null : (
          <Field
            label="Mesh invite link or 8-character code"
            htmlFor="oauth-invite"
            hint="In Doriterm Desktop, open Connect a device → Phone or browser to copy the link, or run doriface-host mesh pair."
            error={inviteError}
          >
            <Input
              id="oauth-invite"
              className="min-h-11"
              placeholder="Paste invite link or 8-character code"
              value={inviteText}
              autoComplete="off"
              spellCheck={false}
              onValueChange={controller.setInviteText}
            />
          </Field>
        )}
        {actionError === undefined ? null : (
          <Notice tone="error" title="Could not start authorization">
            {actionError}
          </Notice>
        )}
        <div className="flex flex-col gap-2">
          <Button
            type="submit"
            variant="primary"
            size="lg"
            loading={dialing}
            disabled={!nameValid || (!paired && inviteText.trim() === "")}
          >
            {paired ? "Approve" : "Continue"}
          </Button>
          <Button type="button" variant="ghost" size="lg" disabled={dialing} onClick={() => void controller.deny()}>
            Deny
          </Button>
        </div>
      </form>
    </main>
  );
}

export interface OAuthAuthorizePageProps {
  readonly search: string;
  readonly api: OAuthApi;
  readonly connection: ConnectionState;
  readonly docCalls?: DocCalls | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly onRedirect: (url: string) => void;
}

export function OAuthAuthorizePage(props: OAuthAuthorizePageProps) {
  const controller = useOAuthAuthorize(props);
  return <OAuthAuthorizeView controller={controller} />;
}

const defaultApi = createOAuthApi();
const assignLocation = (url: string): void => window.location.assign(url);

/** Lazy-loaded route screen for `/oauth/authorize`. */
export function OAuthAuthorizeRoute() {
  const connection = useConnection();
  return (
    <OAuthAuthorizePage
      search={window.location.search}
      api={defaultApi}
      connection={connection}
      onRedirect={assignLocation}
    />
  );
}
