// `offgraph enable`, `offgraph disable` and `offgraph doctor`.
import { StackError, tryGt, tryRun } from "./process.mjs";
import { addToShell, findRealGt, removeFromShell, removeShim, shellSetup, shimFile, shimStatus, writeShim } from "./shim.mjs";
import { color, step } from "./ui.mjs";

export function enable({ modifyShell }) {
  if (process.platform === "win32") throw new StackError("`offgraph enable` works on macOS and Linux only. Use `offgraph submit` and `offgraph sync`.");
  if (!findRealGt()) throw new StackError("The Graphite CLI is not installed. See https://graphite.com/docs/install-the-cli.");
  writeShim();
  step(`Wrote ${shimFile()}`);

  const setup = shellSetup();
  if (!modifyShell || !setup.file) {
    return step(`\nAdd this line at the end of your shell startup file:\n\n  ${setup.line}\n`);
  }
  step(addToShell(setup) ? `Added it to PATH in ${setup.file}` : `${setup.file} already has it on PATH`);
  step(`\n✅ \`gt submit\` and \`gt sync\` use offgraph in each new terminal. Undo this with \`offgraph disable\`.`);
}

export function disable() {
  removeShim();
  const { file } = shellSetup();
  if (removeFromShell({ file })) step(`Removed the PATH line from ${file}`);
  step("✅ `gt submit` and `gt sync` use Graphite again.");
}

const atLeast = (version, wanted) => {
  const actual = version.split(".").map(Number);
  const [major, minor] = wanted.split(".").map(Number);
  return actual[0] > major || (actual[0] === major && actual[1] >= minor);
};

/** Changes nothing. Returns true when each check that offgraph needs is good. */
export function doctor() {
  const checks = [];
  const check = (ok, label, hint) => checks.push({ ok, label, hint });

  const gitVersion = tryRun("git", ["--version"]).out.match(/\d+\.\d+(\.\d+)?/)?.[0] ?? "0.0";
  check(atLeast(gitVersion, "2.40"), `Git ${gitVersion}`, "offgraph needs Git 2.40 or newer.");

  const realGt = findRealGt();
  const gtVersion = realGt ? tryGt("--version").out : null;
  check(Boolean(realGt), realGt ? `Graphite CLI ${gtVersion} (${realGt})` : "Graphite CLI", "Install it: https://graphite.com/docs/install-the-cli");

  const hasGh = commandWorks("gh", ["--version"]);
  check(hasGh, "GitHub CLI", "Install it: https://cli.github.com");
  if (hasGh) {
    check(commandWorks("gh", ["auth", "status"]), "GitHub login", "Run `gh auth login`.");
    check(commandWorks("gh", ["stack", "--version"]), "GitHub stack extension", "Run `gh extension install github/gh-stack`.");
  }

  for (const { ok, label, hint } of checks) {
    console.log(`${ok ? color.green("✓") : color.red("✗")} ${label}${ok ? "" : `\n    ${hint}`}`);
  }
  const status = {
    active: `${color.green("✓")} \`gt submit\` and \`gt sync\` use offgraph`,
    shadowed: `${color.yellow("!")} The wrapper exists, but another \`gt\` comes first on PATH. Open a new terminal, or move its PATH line to the end of your startup file.`,
    missing: `${color.dim("-")} \`gt submit\` and \`gt sync\` use Graphite. Run \`offgraph enable\` to change that.`,
  };
  console.log(status[shimStatus()]);
  return checks.every(({ ok }) => ok);
}

function commandWorks(command, args) {
  try {
    return tryRun(command, args).ok;
  } catch {
    return false;
  }
}
