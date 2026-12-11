import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { readAliases, resolveGtCommand } from "./aliases.mjs";
import { SUBMIT, SYNC, parseOptions } from "./options.mjs";
import { StackError } from "./process.mjs";
import { disable, doctor, enable } from "./setup.mjs";
import { SUBMIT_HELP, submit } from "./submit.mjs";
import { SYNC_HELP, sync } from "./sync.mjs";
import { color, configureUi } from "./ui.mjs";

const HELP = `Keep the Graphite CLI for local stacks. Submit and sync them through GitHub.

Usage: offgraph <command> [options]

  submit    Push the current stack and open or update its pull requests
  sync      Sync all local stacks with GitHub
  enable    Make \`gt submit\` and \`gt sync\` use offgraph
              --no-modify-shell  Print the PATH line, do not add it
  disable   Undo \`offgraph enable\`
  doctor    Check that this machine has what offgraph needs

  -h, --help     Show this help
  -v, --version  Show the version

Run \`offgraph submit --help\` or \`offgraph sync --help\` for their options.
Not affiliated with Graphite.`;

const STACK_COMMANDS = {
  submit: { options: SUBMIT, help: SUBMIT_HELP, body: submit },
  sync: { options: SYNC, help: SYNC_HELP, body: sync },
};

async function runStackCommand(name, args) {
  const { options, help, body } = STACK_COMMANDS[name];
  const values = parseOptions(args, options);
  if (values.help) return console.log(help);
  if (values.cwd) process.chdir(values.cwd);
  configureUi({ quiet: values.quiet ?? false, interactive: values.interactive ?? true });
  await body(values);
}

async function dispatch(argv) {
  const [command, ...args] = argv;
  if (Object.hasOwn(STACK_COMMANDS, command ?? "")) return runStackCommand(command, args);
  switch (command) {
    // The wrapper sends the full `gt` command line here.
    case "gt": {
      const resolved = resolveGtCommand(args, readAliases());
      if (!Object.hasOwn(STACK_COMMANDS, resolved.command ?? "")) throw new StackError(`offgraph has no \`${resolved.command}\` command.`);
      return runStackCommand(resolved.command, resolved.args);
    }
    case "enable": {
      const { values } = parseArgs({ args, options: { "modify-shell": { type: "boolean" } }, allowNegative: true });
      return enable({ modifyShell: values["modify-shell"] ?? true });
    }
    case "disable":
      return disable();
    case "doctor":
      if (!doctor()) process.exitCode = 1;
      return;
    case "-v":
    case "--version":
      return console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
    case undefined:
    case "help":
    case "-h":
    case "--help":
      return console.log(HELP);
    default:
      throw new StackError(`Unknown command \`${command}\`. Run \`offgraph --help\`.`);
  }
}

export async function main(argv) {
  try {
    await dispatch(argv);
  } catch (error) {
    const isExpected = error instanceof StackError || error?.code?.startsWith?.("ERR_PARSE_ARGS");
    if (!isExpected) throw error;
    console.error(`${color.red("ERROR:")} ${error.message}`);
    process.exitCode = 1;
  }
}
