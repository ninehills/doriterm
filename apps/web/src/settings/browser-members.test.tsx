import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { fetchOAuthDevices, type OAuthMcpDevice, revokeOAuthDevice } from "../oauth/mcp-devices.ts";
import { BrowserMemberList, revokeMcpMember } from "./browser-members.tsx";

const now = 1_800_000_000_000;
const clients = [{ hostId: "browser", name: "phone-browser", signPub: "self" }];

test("a client row attributes the last recorded session to its reporting machine", () => {
  const html = renderToStaticMarkup(
    <BrowserMemberList
      clients={clients}
      self="self"
      observer="Beta"
      now={now}
      observations={[{ hostId: "browser", lastSessionAt: now - 120_000 }]}
    />,
  );
  expect(html).toContain("phone-browser (this browser)");
  expect(html).toContain("Last session on Beta: 2m ago");
  expect(html).toContain("Copy the command that removes phone-browser");
});

test("an absent timestamp is not recorded, without claiming never or borrowing another client's session", () => {
  const html = renderToStaticMarkup(
    <BrowserMemberList
      clients={clients}
      self="self"
      observer="Beta"
      now={now}
      observations={[{ hostId: "browser" }, { hostId: "other", lastSessionAt: now - 120_000 }]}
    />,
  );
  expect(html).toContain("Last session on Beta: not recorded");
  expect(html).not.toContain("never");
  expect(html).not.toContain("2m ago");
});

test("a missing status report leaves session time unavailable rather than claiming never", () => {
  const html = renderToStaticMarkup(
    <BrowserMemberList clients={clients} self="self" observer={undefined} observations={undefined} now={now} />,
  );
  expect(html).toContain("Last session: unavailable");
  expect(html).not.toContain("never");
});

test("a matching MCP device shows an MCP badge, OAuth client details, and a Revoke control", () => {
  const mcpDevices: readonly OAuthMcpDevice[] = [
    {
      deviceId: "dev_chatgpt",
      displayName: "chatgpt-mcp",
      clientName: "ChatGPT",
      meshId: "mesh_1",
      hostId: "mcp-host-1",
      signPub: "mcp-sign-pub-1",
      createdAt: now - 3_600_000,
      lastCallAt: now - 300_000,
      revokedAt: null,
    },
  ];
  const html = renderToStaticMarkup(
    <BrowserMemberList
      clients={[...clients, { hostId: "mcp-host-1", name: "chatgpt-mcp", signPub: "mcp-sign-pub-1" }]}
      self="self"
      observer="Beta"
      now={now}
      observations={[
        { hostId: "browser", lastSessionAt: now - 120_000 },
        { hostId: "mcp-host-1", lastSessionAt: now - 60_000 },
      ]}
      mcpDevices={mcpDevices}
    />,
  );
  expect(html).toContain(">MCP<");
  expect(html).toContain("OAuth client: ChatGPT · Last MCP call: 5m ago");
  expect(html).toContain('aria-label="Revoke chatgpt-mcp"');
});

test("fetchOAuthDevices reads /oauth/devices and degrades silently when disabled (404 or HTML)", async () => {
  let mode: "ok" | "404" | "html" = "ok";
  const revoked: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/oauth/devices") {
        if (mode === "404") return new Response("not found", { status: 404 });
        if (mode === "html")
          return new Response("<!doctype html><html></html>", { headers: { "content-type": "text/html" } });
        return Response.json({
          devices: [
            {
              deviceId: "dev_1",
              displayName: "claude-mcp",
              clientName: "Claude",
              meshId: "mesh_1",
              hostId: "host_mcp_1",
              signPub: "sign_pub_1",
              createdAt: now - 600_000,
              lastCallAt: now - 60_000,
              revokedAt: null,
            },
          ],
        });
      }
      if (url.pathname === "/oauth/devices/dev_1/revoke" && request.method === "POST") {
        revoked.push("dev_1");
        return Response.json({ ok: true });
      }
      return new Response("not found", { status: 404 });
    },
  });
  try {
    const baseUrl = server.url.origin;
    const loaded = await fetchOAuthDevices(baseUrl);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.clientName).toBe("Claude");

    mode = "404";
    expect(await fetchOAuthDevices(baseUrl)).toEqual([]);

    mode = "html";
    expect(await fetchOAuthDevices(baseUrl)).toEqual([]);

    const meshCalls: { readonly member: string; readonly expect?: readonly string[] }[] = [];
    const ok = await revokeMcpMember("dev_1", "host_mcp_1", {
      revokeOAuth: (id) => revokeOAuthDevice(id, baseUrl),
      meshRevoke: async (member, expected) => {
        meshCalls.push({ member, ...(expected === undefined ? {} : { expect: expected }) });
        return {
          written: expected !== undefined,
          subjects: [],
          clients: [{ hostId: "host_mcp_1", name: "claude-mcp" }],
        };
      },
    });
    expect(ok).toBe(true);
    expect(revoked).toEqual(["dev_1"]);
    expect(meshCalls).toEqual([{ member: "host_mcp_1" }, { member: "host_mcp_1", expect: ["host_mcp_1"] }]);
  } finally {
    server.stop(true);
  }
});
