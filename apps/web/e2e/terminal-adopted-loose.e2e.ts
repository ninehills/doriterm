import { expect, test } from "./fixtures.ts";
import { routeHcSocket } from "./hc-socket.ts";
import { MACHINE_NAME } from "./machine.ts";
import { machineRow, newOn } from "./machine-switch.ts";

// The service worker reloads the page once it takes control; only pwa.e2e.ts tests it.
test.use({ serviceWorkers: "block" });

// A terminal opened while its machine's layout is still being read gets a tab of the screen's own, which the layout
// adopts once it is read: when the program ends, the adopted tab closes and the screen's own must not come back.
test("a terminal opened on an added machine while its layout loads closes its tab when its program ends", async ({
  page,
}) => {
  const socket = await routeHcSocket(page);
  const layoutRead = `"method":"doc.get","params":{"name":"herdr-app","on":"${MACHINE_NAME}"}`;
  let first = true;
  const layout = socket.holdFromHost((frame) => {
    if (!first) return false;
    const ids = socket
      .sent()
      .filter((sent) => sent.includes(layoutRead))
      .map((sent) => /"id":(\d+)/.exec(sent)?.[1]);
    first = !ids.some((id) => id !== undefined && frame.includes(`{"id":${id},"jsonrpc"`));
    return !first;
  });
  await page.goto("/");
  await expect(machineRow(page)).toContainText("connected", { timeout: 20_000 });
  await expect.poll(() => first).toBe(false);
  await newOn(page).click({ force: true });
  const focused = page.locator('[data-focused="true"] [data-terminal]');
  await expect(focused).toHaveAttribute("data-terminal", new RegExp(`^${MACHINE_NAME}/t[0-9a-z]+$`), {
    timeout: 15_000,
  });
  const terminal = page.locator(`[data-terminal="${(await focused.getAttribute("data-terminal")) ?? ""}"]`);
  await expect(terminal).toContainText("$", { timeout: 15_000 });
  layout();
  const adopted = `"method":"doc.set","params":{"name":"herdr-app","on":"${MACHINE_NAME}"`;
  await expect.poll(() => socket.sent().some((sent) => sent.includes(adopted)), { timeout: 15_000 }).toBe(true);

  const tabs = page.getByRole("tablist", { name: "Tabs" }).getByRole("tab");
  await terminal.click();
  await page.keyboard.type("exit");
  await page.keyboard.press("Enter");
  await expect(tabs).toHaveCount(0, { timeout: 15_000 });
});
