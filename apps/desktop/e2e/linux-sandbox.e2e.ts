// The Linux AppImage's renderers run under Chromium's OS sandbox wherever the machine allows it, and the app still starts
// where it does not. AppRun probes user namespaces on every launch path; DORIFACE_E2E_EXPECT_SANDBOX names the branch this
// machine takes: `on` (seccomp-bpf in every renderer, no --no-sandbox) or `off` (today's fallback: the window opens with
// --no-sandbox). The release smoke runs both, on stock Ubuntu 24.04 and after relaxing its user-namespace restriction.
import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DrivenApp, launchApp } from "./app-driver.ts";
import { scratchHcSession } from "./hc-session.ts";
import { packagedExecutable } from "./launch.ts";
import { processTree, readOr } from "./process-memory.ts";

const expected = process.env["DORIFACE_E2E_EXPECT_SANDBOX"];

test.skip(
  process.platform !== "linux" || packagedExecutable === undefined || expected === undefined,
  "the OS sandbox decision is the Linux AppImage's: the release smoke names the branch with DORIFACE_E2E_EXPECT_SANDBOX",
);

let app: DrivenApp | undefined;
let profile: string | undefined;
let hc: ReturnType<typeof scratchHcSession> | undefined;

test.afterAll(async () => {
  try {
    await app?.close();
  } finally {
    await hc?.dispose();
    if (profile !== undefined) rmSync(profile, { recursive: true, force: true });
  }
});

test("the renderers run under the OS sandbox exactly where this machine allows it", async () => {
  if (expected !== "on" && expected !== "off") throw new Error("set DORIFACE_E2E_EXPECT_SANDBOX to on or off");
  profile = mkdtempSync(join(tmpdir(), "dd-linux-sandbox-"));
  hc = scratchHcSession();
  const env = Object.fromEntries(
    Object.entries({ ...process.env, ...hc.env }).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  app = await launchApp([`--user-data-dir=${profile}`], { env });
  const page = await app.firstWindow();
  await page.waitForSelector("#root > *");
  // Start this computer's host as a first run does, so the launch is the whole app and not only its window.
  const started = await page.evaluate(async () => {
    const answer = await window.doriface?.startLocalHost();
    return answer !== undefined && !("failure" in answer);
  });
  expect(started).toBe(true);
  const pid = app.process().pid;
  if (pid === undefined) throw new Error("the app has no process id");
  const tree = processTree(pid).map(({ pid: child }) => {
    // Chromium rewrites its processes' titles, so a cmdline can be one string joined by spaces rather than by NULs.
    const args = readOr(`/proc/${child}/cmdline`).split(/[\0 ]/);
    const status = readOr(`/proc/${child}/status`);
    return {
      args,
      type: args.find((arg) => arg.startsWith("--type="))?.slice("--type=".length),
      seccomp: /^Seccomp:\s+(\d+)$/m.exec(status)?.[1],
      // More than one pid on NSpid: the process runs in a pid namespace of its own, which both the user-namespace and
      // the setuid sandbox give a renderer; --no-sandbox does not.
      ownPidNamespace: (/^NSpid:\s+(.+)$/m.exec(status)?.[1]?.trim().split(/\s+/).length ?? 0) > 1,
    };
  });
  const browser = tree.find(({ args, type }) => type === undefined && /[/\\]Doriterm$/.test(args[0] ?? ""));
  const renderers = tree.filter(({ type }) => type === "renderer");
  const noSandbox = browser?.args.includes("--no-sandbox");
  console.log(
    `browser noSandbox=${String(noSandbox)} renderers ${JSON.stringify(renderers.map(({ seccomp, ownPidNamespace }) => ({ seccomp, ownPidNamespace })))}`,
  );
  expect(browser).toBeDefined();
  expect(renderers.length).toBeGreaterThan(0);
  if (expected === "on") {
    expect(noSandbox).toBe(false);
    for (const { seccomp, ownPidNamespace } of renderers)
      expect({ seccomp, ownPidNamespace }).toEqual({ seccomp: "2", ownPidNamespace: true });
  } else {
    expect(noSandbox).toBe(true);
    for (const { ownPidNamespace } of renderers) expect(ownPidNamespace).toBe(false);
  }
});
