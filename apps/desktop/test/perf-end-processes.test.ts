import { describe, expect, test } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { endProcesses, treePids } from "../scripts/perf/process-memory.ts";

// The kept child is detached, as the label's core is: a child that is not shares its parent's job on Windows and
// ends with it whatever quit does.
const PARENT = `
const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], { stdio: "ignore", detached: true });
console.log(child.pid);
setInterval(() => {}, 1 << 30);
`;

function alive(pid: number): boolean {
  if (process.platform !== "win32") {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
  return execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/NH"])
    .toString()
    .includes(String(pid));
}

describe("the perf probe's quit (#3989)", () => {
  test("ends the app's leftovers and never a process kept under them, as the label's core is on Windows", async () => {
    const parent = spawn("node", ["-e", PARENT], { stdio: ["ignore", "pipe", "inherit"] });
    const kept = await new Promise<number>((resolve, reject) => {
      parent.once("error", reject);
      createInterface({ input: parent.stdout }).once("line", (line) => resolve(Number(line)));
    });
    const gone = new Promise<void>((resolve) => parent.once("exit", () => resolve()));
    try {
      const leftovers = treePids(parent.pid ?? 0, [kept]);
      expect(leftovers).toEqual([parent.pid ?? 0]);
      endProcesses(leftovers);
      await gone;
      expect(alive(kept)).toBe(true);
    } finally {
      endProcesses([kept]);
    }
  });
});
