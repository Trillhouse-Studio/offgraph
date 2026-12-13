// The `gt` wrapper. It sits before the real `gt` on PATH, sends `submit` and
// `sync` to offgraph, and passes every other command through.
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MARKER = "# offgraph gt wrapper";
const BLOCK_START = "# >>> offgraph >>>";
const BLOCK_END = "# <<< offgraph <<<";

export const shimDirectory = () => path.join(homedir(), ".offgraph", "bin");
export const shimFile = () => path.join(shimDirectory(), "gt");
const cliFile = () => realpathSync(fileURLToPath(new URL("../bin/offgraph.mjs", import.meta.url)));

const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * Written in `sh` and not in Node, because it runs before every `gt` command.
 * The saved paths go stale after an upgrade, so `offgraph` on PATH is second.
 */
function shimSource() {
  return `#!/bin/sh
${MARKER}. Made by \`offgraph enable\`; \`offgraph disable\` removes it.
node=${quote(process.execPath)}
cli=${quote(cliFile())}

command=
skip=
for arg in "$@"; do
  if [ -n "$skip" ]; then skip=; continue; fi
  case "$arg" in
    --cwd) skip=1 ;;
    -*) ;;
    *) command=$arg; break ;;
  esac
done

target=$command
case "$command" in
  ss) target=submit ;;
esac
aliases="\${XDG_CONFIG_HOME:-$HOME/.config}/graphite/aliases"
if [ -n "$command" ] && [ -r "$aliases" ]; then
  while read -r name first rest || [ -n "$name" ]; do
    if [ "$name" = "$command" ]; then target=$first; fi
  done < "$aliases"
fi

case "$target" in
  submit | s | sync)
    export OFFGRAPH_AS_GT=1
    if [ -x "$node" ] && [ -f "$cli" ]; then exec "$node" "$cli" gt "$@"; fi
    if command -v offgraph > /dev/null 2>&1; then exec offgraph gt "$@"; fi
    echo "ERROR: offgraph is not installed any more. Install it again, or delete $0 to use Graphite." >&2
    exit 127
    ;;
esac

marker=${quote(MARKER.slice(2))}
old_ifs=$IFS
IFS=:
for directory in $PATH; do
  candidate="\${directory:-.}/gt"
  # Skip each offgraph wrapper, not only this one: two of them would call each other forever.
  if [ -f "$candidate" ] && [ -x "$candidate" ] && ! head -c 200 "$candidate" | grep -q "$marker"; then
    IFS=$old_ifs
    exec "$candidate" "$@"
  fi
done
echo "ERROR: the Graphite CLI is not installed. See https://graphite.com/docs/install-the-cli." >&2
exit 127
`;
}

function isExecutable(file) {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Reads only the start: the real `gt` is a large binary. */
function isShim(file) {
  const start = Buffer.alloc(200);
  const handle = openSync(file, "r");
  readSync(handle, start);
  closeSync(handle);
  return start.includes(MARKER);
}

const gtFiles = () =>
  (process.env.PATH ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .map((directory) => path.join(directory, "gt"))
    .filter(isExecutable);

export const findRealGt = () => gtFiles().find((file) => !isShim(file)) ?? null;

/** "missing", "shadowed" when the real `gt` comes first on PATH, or "active". */
export function shimStatus() {
  if (!existsSync(shimFile())) return "missing";
  const first = gtFiles()[0];
  return first && isShim(first) ? "active" : "shadowed";
}

/** The startup file to change and the line that puts the wrapper first on PATH. */
export function shellSetup() {
  const shell = path.basename(process.env.SHELL ?? "");
  const home = homedir();
  const exportLine = `export PATH="$HOME/.offgraph/bin:$PATH"`;
  if (shell === "zsh") return { file: path.join(process.env.ZDOTDIR || home, ".zshrc"), line: exportLine };
  if (shell === "bash") {
    const name = process.platform === "darwin" ? ".bash_profile" : ".bashrc";
    return { file: path.join(home, name), line: exportLine };
  }
  if (shell === "fish") {
    const config = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
    return { file: path.join(config, "fish", "config.fish"), line: `set -gx PATH "$HOME/.offgraph/bin" $PATH` };
  }
  return { file: null, line: exportLine };
}

export function writeShim() {
  mkdirSync(shimDirectory(), { recursive: true });
  writeFileSync(shimFile(), shimSource());
  chmodSync(shimFile(), 0o755);
}

export const removeShim = () => rmSync(shimFile(), { force: true });

/** Returns false when the startup file already has the block. */
export function addToShell({ file, line }) {
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (text.includes(BLOCK_START)) return false;
  const gap = text === "" || text.endsWith("\n") ? "" : "\n";
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${text}${gap}${BLOCK_START}\n${line}\n${BLOCK_END}\n`);
  return true;
}

/** Removes only the block that `addToShell` wrote. Returns false when there is none. */
export function removeFromShell({ file }) {
  if (!file || !existsSync(file)) return false;
  const text = readFileSync(file, "utf8");
  const start = text.indexOf(`${BLOCK_START}\n`);
  const end = text.indexOf(`${BLOCK_END}\n`, start);
  if (start === -1 || end === -1) return false;
  writeFileSync(file, text.slice(0, start) + text.slice(end + BLOCK_END.length + 1));
  return true;
}
