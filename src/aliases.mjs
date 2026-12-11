import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** `gt` has these without an entry in the aliases file. */
const DEFAULTS = { ss: ["submit", "--stack"] };
const BUILT_IN = { s: "submit" };

export function readAliases() {
  const config = process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config");
  const file = path.join(config, "graphite", "aliases");
  const aliases = new Map(Object.entries(DEFAULTS));
  if (!existsSync(file)) return aliases;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const [name, ...words] = line.trim().split(/\s+/);
    if (name && !name.startsWith("#") && words.length > 0) aliases.set(name, words);
  }
  return aliases;
}

/** Splits `gt` arguments into the command and the rest, with aliases replaced. */
export function resolveGtCommand(args, aliases) {
  let index = 0;
  while (index < args.length && args[index].startsWith("-")) index += args[index] === "--cwd" ? 2 : 1;
  const [first, ...added] = aliases.get(args[index]) ?? [args[index]];
  return {
    command: BUILT_IN[first] ?? first,
    args: [...args.slice(0, index), ...added, ...args.slice(index + 1)],
  };
}
