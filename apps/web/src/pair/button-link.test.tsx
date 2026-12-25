import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
// React DOM loads before happy-dom is registered, so it keeps Bun's own timers (#4043).
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Button } from "@doriface/ui";

// A Button drawn as a link stays a link and logs nothing (#2885). Base UI's button checks its element in an effect,
// which only a real DOM runs, so this renders into happy-dom rather than to a string.

let root: Root;
let host: HTMLElement;

beforeAll(() => {
  GlobalRegistrator.register();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

afterAll(async () => {
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  await GlobalRegistrator.unregister();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function draw(element: ReactElement): Promise<{ readonly node: Element; readonly errors: unknown[][] }> {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(element));
  const errors = logged.mock.calls.map((call) => [...call]);
  logged.mockRestore();
  const node = host.firstElementChild;
  if (node === null) throw new Error("nothing was drawn");
  return { node, errors };
}

test("a Button drawn as a link is a link with the button's look, and logs nothing", async () => {
  const { node, errors } = await draw(
    <Button variant="primary" size="lg" className="extra" render={<a href="/settings#connect" />}>
      Connect a machine
    </Button>,
  );
  expect(errors).toEqual([]);
  expect(node.tagName).toBe("A");
  expect(node.getAttribute("href")).toBe("/settings#connect");
  expect(node.getAttribute("role")).toBeNull();
  expect(node.getAttribute("type")).toBeNull();
  expect(node.className).toContain("bg-primary");
  expect(node.className).toContain("h-(--control-lg)");
  expect(node.className).toContain("extra");
  expect(node.textContent).toBe("Connect a machine");
});

test("a link's own props and the Button's handlers reach the element", async () => {
  let clicks = 0;
  const { node } = await draw(
    <Button render={<a href="https://example.com/invite" target="_blank" rel="noreferrer" />} onClick={() => clicks++}>
      Open invite
    </Button>,
  );
  expect(node.getAttribute("target")).toBe("_blank");
  expect(node.getAttribute("rel")).toBe("noreferrer");
  node.addEventListener("click", (event) => event.preventDefault());
  await act(async () => (node as HTMLElement).click());
  expect(clicks).toBe(1);
});

test("a Button is still a native button", async () => {
  const { node, errors } = await draw(<Button>Save</Button>);
  expect(errors).toEqual([]);
  expect(node.tagName).toBe("BUTTON");
  expect(node.getAttribute("type")).toBe("button");
});

test("a Button given a <button> to render is still a native button", async () => {
  const { node, errors } = await draw(<Button render={<button />}>Save</Button>);
  expect(errors).toEqual([]);
  expect(node.tagName).toBe("BUTTON");
  expect(node.getAttribute("type")).toBe("button");
});
