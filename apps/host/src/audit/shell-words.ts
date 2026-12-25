/** One word of a shell line: as written (quotes kept), and as the shell reads it (quotes removed). */
export interface ShellWord {
  readonly raw: string;
  readonly text: string;
  /** A control operator (`&&`, `||`, `;`, `|`, `&`, `(`, `)`), which separates commands. */
  readonly operator: boolean;
}

const OPERATORS = ["&&", "||", ";;", ";", "|", "&", "(", ")"] as const;
const SPACE = /\s/;

/**
 * Splits a POSIX shell line into words the way the shell does, so a quoted value stays one word whatever spaces it
 * holds: `PASS="a b c"` is one word. A quote that is never closed takes the rest of the line into its word, so a
 * secret after it is never left as a word of its own. Expansions are not performed; a word keeps them as written.
 */
export function shellWords(line: string): ShellWord[] {
  const words: ShellWord[] = [];
  let raw = "";
  let text = "";
  let started = false;
  const end = (): void => {
    if (started) words.push({ raw, text, operator: false });
    raw = "";
    text = "";
    started = false;
  };
  for (let at = 0; at < line.length;) {
    const c = line[at] ?? "";
    if (SPACE.test(c)) {
      end();
      at++;
      continue;
    }
    const operator = OPERATORS.find((op) => line.startsWith(op, at));
    if (operator !== undefined) {
      end();
      words.push({ raw: operator, text: operator, operator: true });
      at += operator.length;
      continue;
    }
    started = true;
    if (c === "\\") {
      raw += line.slice(at, at + 2);
      text += line[at + 1] ?? "";
      at += 2;
    } else if (c === "'" || c === '"') {
      const close = quoteEnd(line, at, c);
      raw += line.slice(at, close + 1);
      text += unquote(line.slice(at + 1, close), c);
      at = close + 1;
    } else {
      raw += c;
      text += c;
      at++;
    }
  }
  end();
  return words;
}

/** Where the quote opened at `at` closes; the line's last index when it never does. */
function quoteEnd(line: string, at: number, quote: string): number {
  for (let i = at + 1; i < line.length; i++) {
    if (quote === '"' && line[i] === "\\") i++;
    else if (line[i] === quote) return i;
  }
  return line.length;
}

const unquote = (inner: string, quote: string): string => (quote === '"' ? inner.replace(/\\(["\\$`])/g, "$1") : inner);
