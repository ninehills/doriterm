import type { Page } from "@playwright/test";
import { E2E_HOST_PORT } from "./config.ts";
import { setCoreDoc } from "./core-doc.ts";

const HOST_INFO_DOC = "doriface-host";
// A host OS, faked without touching the real host's document: this page's reads are pointed at a document of the same
// length that says the chosen OS. The rest of the hc stream passes through as it is.
const FAKED_DOC = `${HOST_INFO_DOC.slice(0, -1)}x`;
// A read of this core's own document; one with `on` asks another machine, whose core holds no faked document.
const READ = `{"name":"${HOST_INFO_DOC}"}`;
const FAKED_READ = `{"name":"${FAKED_DOC}"}`;

/**
 * Makes the host under test report `os`, whatever the machine running the tests is. A spec that asserts a Mac key on
 * a Linux runner needs this: the bar belongs to the host, so the host has to be the one saying "darwin".
 */
export async function fakeHostOs(page: Page, os: "linux" | "darwin"): Promise<void> {
  setCoreDoc(FAKED_DOC, { v: 1, os });
  await page.routeWebSocket(`ws://127.0.0.1:${E2E_HOST_PORT}/v1/hc`, (socket) => {
    const host = socket.connectToServer();
    socket.onMessage((frame) => {
      const text = typeof frame === "string" ? frame : frame.toString("latin1");
      // One websocket frame carries several calls, so every read in it is rewritten, not only the first: a second reader's
      // call in the same frame otherwise got the real host's OS. The names have the same length, so the frame's
      // length prefixes stay true.
      host.send(text.includes(READ) ? Buffer.from(text.replaceAll(READ, FAKED_READ), "latin1") : frame);
    });
    host.onMessage((message) => socket.send(message));
  });
}
