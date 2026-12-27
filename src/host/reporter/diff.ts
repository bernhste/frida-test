import chalk from "chalk";
import type { TestError } from "../protocol.js";
import { escapeControlChars } from "../sanitize.js";

export type DiffLine = { kind: "same" | "expected" | "actual"; text: string };

// Avoid O(n^2) LCS blowup on huge values.
const MAX_DIFF_LINES = 2000;

export function diffLines(expected: string, actual: string): DiffLine[] {
  const a = expected.split("\n");
  const b = actual.split("\n");
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push({ kind: "same", text: a[i++] });
      j++;
    } else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
      // On a tie the expected line goes first, as in Jest.
      lines.push({ kind: "expected", text: a[i++] });
    } else {
      lines.push({ kind: "actual", text: b[j++] });
    }
  }
  return lines;
}

export function formatErrorDiff(error: TestError): string[] {
  if (error.expected === undefined || error.actual === undefined) return [];
  // Sanitize before chalk adds ANSI color codes.
  const expected = escapeControlChars(error.expected);
  const actual = escapeControlChars(error.actual);
  if (expected === actual) {
    const reason =
      error.matcher === undefined || error.matcher === "toBe"
        ? "equal in structure, but not the same object"
        : "the difference is in a part that is not printed, e.g. after the first 100 items";
    return [chalk.dim(`Received: ${firstLine(actual)} (${reason})`)];
  }
  const header = [chalk.green("- Expected"), chalk.red("+ Received"), ""];
  if (expected.split("\n").length > MAX_DIFF_LINES || actual.split("\n").length > MAX_DIFF_LINES) {
    return [...header, ...prefixed(expected, "- ", chalk.green), ...prefixed(actual, "+ ", chalk.red)];
  }
  return [
    ...header,
    ...diffLines(expected, actual).map(({ kind, text }) =>
      kind === "same" ? chalk.dim(`  ${text}`) : kind === "expected" ? chalk.green(`- ${text}`) : chalk.red(`+ ${text}`),
    ),
  ];
}

function prefixed(text: string, prefix: string, color: (s: string) => string): string[] {
  return text.split("\n").map((line) => color(`${prefix}${line}`));
}

function firstLine(text: string): string {
  const newline = text.indexOf("\n");
  return newline === -1 ? text : `${text.slice(0, newline)} …`;
}
