import { createInterface } from "node:readline/promises";

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : String(text));
export const color = {
  bold: paint("1"),
  dim: paint("2"),
  red: paint("31"),
  green: paint("32"),
  yellow: paint("33"),
  blue: paint("94"),
  cyan: paint("36"),
};

/** How the user started offgraph, for use in hints: `gt` through the wrapper, or `offgraph`. */
export const self = process.env.OFFGRAPH_AS_GT ? "gt" : "offgraph";

const state = { quiet: false, interactive: true, hasSection: false };

export function configureUi({ quiet, interactive }) {
  state.quiet = quiet;
  state.interactive = interactive && !quiet;
}

export const isInteractive = () => Boolean(state.interactive && process.stdin.isTTY && process.stdout.isTTY);

export const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export function step(text) {
  if (!state.quiet) console.log(text);
}

export function section(title) {
  step(`${state.hasSection ? "\n" : ""}${color.blue(title)}`);
  state.hasSection = true;
}

/** One warning for a group of branches, so that a long list stays easy to read. */
export function warnList(title, items, hint) {
  if (items.length === 0) return;
  console.log(color.yellow(title));
  for (const [branch, detail] of items) {
    console.log(`${color.yellow("▸")} ${branch}${detail ? color.dim(`  ${detail}`) : ""}`);
  }
  if (hint) console.log(hint);
}

/** Call this only when `isInteractive()`. */
export async function confirm(question) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  prompt.on("SIGINT", () => process.exit(130));
  const answer = (await prompt.question(`${question} ${color.dim("[Y/n]")} `)).trim().toLowerCase();
  prompt.close();
  return answer === "" || answer === "y" || answer === "yes";
}
