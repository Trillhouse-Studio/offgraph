import { spawnSync } from "node:child_process";
import { findRealGt } from "./shim.mjs";

/** An expected stop. The user sees the message and no stack trace. */
export class StackError extends Error {}

export function tryRun(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error?.code === "ENOENT") throw new StackError(`\`${command}\` is not installed.`);
  if (result.error) throw result.error;
  return {
    ok: result.status === 0,
    out: (result.stdout ?? "").trim(),
    err: (result.stderr ?? "").trim(),
  };
}

export function run(command, args, options) {
  const result = tryRun(command, args, options);
  if (!result.ok) throw new StackError(`${command} ${args.join(" ")} failed:\n${result.err || result.out}`);
  return result.out;
}

/** The real Graphite CLI, never the offgraph wrapper: the wrapper would call back into offgraph. */
function gtPath() {
  const file = findRealGt();
  if (!file) throw new StackError("The Graphite CLI is not installed. See https://graphite.com/docs/install-the-cli.");
  return file;
}

export function tryGt(...args) {
  return tryRun(gtPath(), [...args, "--no-interactive"]);
}

export function gt(...args) {
  const result = tryGt(...args);
  if (!result.ok) throw new StackError(`gt ${args.join(" ")} failed:\n${result.err || result.out}`);
  return result.out;
}

export const lines = (text) => text.split("\n").filter(Boolean);
