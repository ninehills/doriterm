import { type Handler, key } from "./android-ime-harness.ts";

/**
 * Replays a log from the keyboard trace page (https://doribot-ai.github.io/keyboard-trace/) against the real handler:
 * each line is "+<ms> <type> name=value ...", with the field's value as the browser left it after that event. The
 * field's value is set from the log before each listener runs, and performance.now reads the logged time.
 */
interface TraceEvent {
  readonly at: number;
  readonly type: string;
  readonly fields: Readonly<Record<string, string>>;
}

const FIELD = /(?<name>\w+)=(?<raw>"(?:[^"\\]|\\.)*"|\S+)/g;

export function parseTrace(log: string): TraceEvent[] {
  const events: TraceEvent[] = [];
  for (const line of log.split("\n")) {
    const head = /^\+(?<at>\d+) (?<type>\w+)/.exec(line.trim())?.groups;
    if (head?.["at"] === undefined || head["type"] === undefined) continue;
    const fields: Record<string, string> = {};
    for (const match of line.matchAll(FIELD)) {
      const { name, raw } = match.groups ?? {};
      if (name !== undefined && raw !== undefined) fields[name] = raw.startsWith('"') ? JSON.parse(raw) : raw;
    }
    events.push({ at: Number(head["at"]), type: head["type"], fields });
  }
  return events;
}

function keyEvent(e: TraceEvent) {
  const keyCode = Number(e.fields["keyCode"]);
  const name = e.fields["key"] ?? "Unidentified";
  return {
    ...key(e.fields["code"] || `Key${keyCode}`, { key: name, keyCode }),
    isComposing: e.fields["isComposing"] === "true",
  };
}

export function replayTrace(handler: Handler, log: string): void {
  const now = performance.now;
  const events = parseTrace(log);
  const start = 10_000;
  try {
    for (const e of events) {
      performance.now = () => start + e.at;
      const value = e.fields["value"];
      switch (e.type) {
        case "keydown":
          handler.handleKeyDown(keyEvent(e));
          break;
        case "keyup":
          handler.handleKeyUp(keyEvent(e));
          break;
        case "compositionstart":
          handler.handleCompositionStart();
          break;
        case "input":
          if (value !== undefined) handler.textarea.value = value;
          handler.handleInput({
            inputType: e.fields["inputType"],
            data: e.fields["data"] === "null" ? null : e.fields["data"],
            isComposing: e.fields["isComposing"] === "true",
          });
          break;
        case "compositionend":
          if (value !== undefined) handler.textarea.value = value;
          handler.handleCompositionEnd({ data: e.fields["data"] ?? "" });
          break;
        // beforeinput, keypress, compositionupdate, focus, blur and selectionchange reach no listener of the handler.
      }
    }
  } finally {
    performance.now = now;
  }
}
