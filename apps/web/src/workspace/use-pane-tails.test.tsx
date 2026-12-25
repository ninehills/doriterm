import type { HcConnection } from "@doriface/client";
import type { CoreInfo, ReadResult } from "@doriface/protocol";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Session } from "./model.ts";
import { tailOf, usePaneTails } from "./use-pane-tails.ts";

// bun test has no DOM: React's client renderer reads `window` and a container (as in use-now.test.tsx), and the poll
// reads from `document` whether the page can be seen, which each test sets.
const watchers = new Set<() => void>();
const page: {
  readonly activeElement: null;
  visibilityState: DocumentVisibilityState;
  readonly addEventListener: (type: string, watcher: () => void) => void;
  readonly removeEventListener: (type: string, watcher: () => void) => void;
} = {
  activeElement: null,
  visibilityState: "visible",
  addEventListener: (_type, watcher) => {
    watchers.add(watcher);
  },
  removeEventListener: (_type, watcher) => {
    watchers.delete(watcher);
  },
};
const view = { HTMLIFrameElement: function NoFrame() {}, document: page };
const container = {
  nodeType: 1,
  nodeName: "DIV",
  tagName: "DIV",
  namespaceURI: "http://www.w3.org/1999/xhtml",
  addEventListener() {},
  removeEventListener() {},
  ownerDocument: { addEventListener() {}, removeEventListener() {}, defaultView: view },
} as unknown as Element;

const clocks = new Map<number, { readonly run: () => void; readonly ms: number }>();

interface Read {
  readonly on: HcConnection;
  readonly terminal: string;
  readonly reply: PromiseWithResolvers<ReadResult>;
}

const asked: Read[] = [];

const studio: CoreInfo = { id: "7c1e4a9d2b6f48e0a3d5c8b1f9e2047a", name: "studio" };
const laptop: CoreInfo = { id: "e48b1f07c3a95d26b8f4e1a07d9c3b52", name: "laptop" };

function fakeConnection(core: CoreInfo = studio): HcConnection {
  const connection = {
    hello: { core },
    call: (method: string, params: { readonly terminal: string }) => {
      const reply = Promise.withResolvers<ReadResult>();
      if (method === "terminal.read") asked.push({ on: connection, terminal: params.terminal, reply });
      return reply.promise;
    },
  } as unknown as HcConnection;
  return connection;
}

const pane = (address: string, fields: Partial<Session> = {}): Session => ({
  address,
  argv: ["claude"],
  cols: 80,
  rows: 24,
  created_ms: 0,
  cwd: "/work",
  labels: {},
  screen: "exact",
  state: "live",
  ...fields,
});

const renders: ReadonlyMap<string, readonly string[]>[] = [];

function Cells(props: { readonly connection: HcConnection; readonly panes: readonly Session[] }): null {
  renders.push(usePaneTails(props.connection, props.panes));
  return null;
}

let root: Root;
const restore: (() => void)[] = [];

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, window: view, document: page });
  page.visibilityState = "visible";
  watchers.clear();
  clocks.clear();
  asked.length = 0;
  renders.length = 0;
  let next = 0;
  const set = spyOn(globalThis, "setInterval").mockImplementation(((run: () => void, ms: number) => {
    next += 1;
    clocks.set(next, { run, ms });
    return next;
  }) as unknown as typeof setInterval);
  const clear = spyOn(globalThis, "clearInterval").mockImplementation(((id: number) => {
    clocks.delete(id);
  }) as unknown as typeof clearInterval);
  restore.push(() => {
    set.mockRestore();
    clear.mockRestore();
  });
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  for (const undo of restore.splice(0)) undo();
  for (const key of ["IS_REACT_ACT_ENVIRONMENT", "window", "document"]) Reflect.deleteProperty(globalThis, key);
});

const render = (connection: HcConnection, panes: readonly Session[]) =>
  act(async () => root.render(<Cells connection={connection} panes={panes} />));
const tick = () =>
  act(async () => {
    for (const clock of clocks.values()) clock.run();
  });
const showPage = () =>
  act(async () => {
    page.visibilityState = "visible";
    for (const watcher of watchers) watcher();
  });
const readAt = (index: number): Read => {
  const read = asked[index];
  if (read === undefined) throw new Error(`no read #${index}: ${asked.length} asked`);
  return read;
};
const answer = (index: number, text: string) =>
  act(async () => readAt(index).reply.resolve({ complete: true, how: "screen", text }));
const fail = (index: number) => act(async () => readAt(index).reply.reject(new Error("link dropped")));
const terminalsAsked = (from = 0): readonly string[] => asked.slice(from).map((read) => read.terminal);
const cells = () => Object.fromEntries(renders.at(-1) ?? []);

describe("usePaneTails: a space screen's cells read their panes' screens", () => {
  test("every pane is read when the screen opens, and every pane again on each 4 s refresh", async () => {
    await render(fakeConnection(), [pane("t1"), pane("t2")]);
    expect(terminalsAsked()).toEqual(["t1", "t2"]);
    await tick();
    expect(terminalsAsked(2)).toEqual(["t1", "t2"]);
    expect([...clocks.values()].map((clock) => clock.ms)).toEqual([4000]);
  });

  test("a hidden page reads nothing, an agent's report included, and every pane at once when it shows", async () => {
    page.visibilityState = "hidden";
    const connection = fakeConnection();
    await render(connection, [pane("t1"), pane("t2")]);
    await render(connection, [pane("t1", { status: { state: "working", msg: "tests" } }), pane("t2")]);
    expect([terminalsAsked(), clocks.size]).toEqual([[], 0]);
    await showPage();
    expect(terminalsAsked()).toEqual(["t1", "t2"]);
  });

  const between = [
    {
      name: "an agent's report reads only its own pane",
      next: [pane("t1"), pane("t2", { status: { state: "blocked", msg: "allow edit?" } })],
      read: ["t2"],
    },
    { name: "a pane that joins is read alone", next: [pane("t1"), pane("t2"), pane("t3")], read: ["t3"] },
  ];
  for (const { name, next, read } of between) {
    test(name, async () => {
      const connection = fakeConnection();
      await render(connection, [pane("t1"), pane("t2")]);
      await render(connection, next);
      expect(terminalsAsked(2)).toEqual(read);
    });
  }

  test("a title with a line break reads no terminal off the screen", async () => {
    await render(fakeConnection(), [pane("t1", { title: "build\nt9" }), pane("t2")]);
    expect(terminalsAsked()).toEqual(["t1", "t2"]);
  });

  test("a pane that leaves takes its lines with it, and an answer still on its way for it is dropped", async () => {
    const connection = fakeConnection();
    await render(connection, [pane("t1"), pane("t2")]);
    await answer(0, "one");
    await answer(1, "two");
    await tick();
    await render(connection, [pane("t1")]);
    await answer(3, "two, late");
    expect(cells()).toEqual({ t1: ["one"] });
  });

  const orders = [
    {
      name: "an older answer landing after a newer one never replaces it",
      first: 1,
      last: 0,
      shown: [["new"], ["new"]],
    },
    {
      name: "an older answer landing first shows until the newer one lands",
      first: 0,
      last: 1,
      shown: [["old"], ["new"]],
    },
  ];
  for (const { name, first, last, shown } of orders) {
    test(name, async () => {
      const texts = ["old", "new"];
      await render(fakeConnection(), [pane("t1")]);
      await tick();
      await answer(first, texts[first] ?? "");
      const afterFirst = renders.at(-1)?.get("t1");
      await answer(last, texts[last] ?? "");
      expect([afterFirst, renders.at(-1)?.get("t1")]).toEqual(shown);
    });
  }

  test("the first render on another core's connection shows none of the last core's lines, and reads every pane on it", async () => {
    const first = fakeConnection(studio);
    const second = fakeConnection(laptop);
    await render(first, [pane("t1")]);
    await answer(0, "first");
    renders.length = 0;
    await render(second, [pane("t1")]);
    expect(renders[0]?.size).toBe(0);
    expect(asked.filter((read) => read.on === second).map((read) => read.terminal)).toEqual(["t1"]);
  });

  test("an answer on the last connection landing after a switch to another core is dropped", async () => {
    const first = fakeConnection(studio);
    const second = fakeConnection(laptop);
    await render(first, [pane("t1")]);
    await tick();
    await render(second, [pane("t1")]);
    await answer(2, "second");
    await answer(1, "first, late");
    expect(cells()).toEqual({ t1: ["second"] });
  });

  test("lines read on another core never come back once the new core answers", async () => {
    await render(fakeConnection(studio), [pane("t1"), pane("t2")]);
    await answer(0, "studio one");
    await answer(1, "studio two");
    await render(fakeConnection(laptop), [pane("t1"), pane("t2")]);
    await answer(2, "laptop one");
    expect(cells()).toEqual({ t1: ["laptop one"] });
  });

  test("a reconnect to the same core keeps the lines on screen until the new connection's answer replaces them", async () => {
    const after = fakeConnection(studio);
    await render(fakeConnection(studio), [pane("t1")]);
    await answer(0, "kept");
    renders.length = 0;
    await render(after, [pane("t1")]);
    expect(renders[0]?.get("t1")).toEqual(["kept"]);
    expect(cells()).toEqual({ t1: ["kept"] });
    expect(readAt(1).on).toBe(after);
    await answer(1, "fresh");
    expect(cells()).toEqual({ t1: ["fresh"] });
  });

  test("a reconnect to the same core drops a late answer on the last connection, and the lines stay as they were", async () => {
    await render(fakeConnection(studio), [pane("t1")]);
    await answer(0, "kept");
    await tick();
    await render(fakeConnection(studio), [pane("t1")]);
    await answer(1, "late");
    expect(cells()).toEqual({ t1: ["kept"] });
  });

  test("a pane removed during a reconnect to the same core takes its lines with it, a late answer for it included", async () => {
    await render(fakeConnection(studio), [pane("t1"), pane("t2")]);
    await answer(0, "one");
    await answer(1, "two");
    await tick();
    await render(fakeConnection(studio), [pane("t1")]);
    await answer(3, "two, late");
    expect(cells()).toEqual({ t1: ["one"] });
  });

  test("a read that fails keeps the lines the cell had", async () => {
    await render(fakeConnection(), [pane("t1")]);
    await answer(0, "kept");
    await tick();
    await fail(1);
    expect(cells()).toEqual({ t1: ["kept"] });
  });

  test("closing the screen stops the refresh and the watch on the page", async () => {
    await render(fakeConnection(), [pane("t1")]);
    await act(async () => root.unmount());
    expect([clocks.size, watchers.size]).toEqual([0, 0]);
  });
});

describe("tailOf: the lines a pane's cell draws", () => {
  const screens = [
    { name: "a blank screen draws nothing", text: "  \n\t\n\n", lines: [] },
    {
      name: "the last 8 lines up to the last one with text, each without its trailing blanks",
      text: "$ make\nstep 1\nstep 2  \nstep 3\nstep 4\n\nstep 5\t\nstep 6\nstep 7\r\ndone   \n   \n\n",
      lines: ["step 2", "step 3", "step 4", "", "step 5", "step 6", "step 7", "done"],
    },
  ];
  for (const { name, text, lines } of screens) test(name, () => expect(tailOf(text)).toEqual(lines));
});
