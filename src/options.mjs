import { parseArgs } from "node:util";
import { StackError } from "./process.mjs";

const flag = (short) => ({ type: "boolean", ...(short ? { short } : {}) });
const value = (short) => ({ type: "string", ...(short ? { short } : {}) });

/** The options that each `gt` command takes. */
const GLOBAL = {
  cwd: value(),
  debug: flag(),
  interactive: flag(),
  verify: flag(),
  quiet: flag("q"),
  help: flag("h"),
};

/** `gt` writes booleans as `--stack=false` too, and `parseArgs` knows only `--no-stack`. */
function normalize(args) {
  return args.map((arg) => {
    const match = arg.match(/^--([a-z-]+)=(true|false)$/);
    if (!match) return arg;
    return match[2] === "true" ? `--${match[1]}` : `--no-${match[1]}`;
  });
}

/**
 * Parse the options of a command. `unsupported` names the `gt` options that
 * offgraph knows and cannot do: those stop with a clear error, so that no
 * option is ignored without a word.
 */
export function parseOptions(args, { command, supported, unsupported }) {
  const { values } = parseArgs({
    args: normalize(args),
    options: { ...GLOBAL, ...supported, ...unsupported },
    allowNegative: true,
  });
  const refused = Object.keys(unsupported).filter((name) => values[name] !== undefined && values[name] !== false);
  if (refused.length > 0) {
    const list = refused.map((name) => `--${name}`).join(", ");
    throw new StackError(`offgraph does not support ${list} for \`${command}\`. Nothing changed.`);
  }
  return values;
}

export const SUBMIT = {
  command: "submit",
  supported: {
    stack: flag("s"),
    draft: flag("d"),
    publish: flag("p"),
    restack: flag(),
    "update-only": flag("u"),
    force: flag("f"),
    confirm: flag("c"),
    "dry-run": flag(),
    branch: value(),
    // offgraph never opens an editor, so `gt submit -n` already gets what it asks for.
    "no-edit": flag("n"),
    // offgraph compares with the trunk on the remote, so a local one that is behind is no problem.
    "ignore-out-of-sync-trunk": flag(),
  },
  unsupported: {
    edit: flag("e"),
    "edit-title": flag(),
    "edit-description": flag(),
    ai: flag(),
    reviewers: value("r"),
    "team-reviewers": value("t"),
    always: flag(),
    "merge-when-ready": flag("m"),
    "rerequest-review": flag(),
    view: flag("v"),
    comment: value(),
    cli: flag(),
    web: flag("w"),
    "target-trunk": value(),
  },
};

export const SYNC = {
  command: "sync",
  supported: {
    restack: flag(),
    force: flag("f"),
    "delete-all": flag("d"),
    "dry-run": flag(),
  },
  unsupported: { all: flag("a") },
};
