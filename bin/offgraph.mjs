#!/usr/bin/env node
// Check the Node version first: `node:sqlite` is a static import further down.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`ERROR: offgraph needs Node 22.13 or newer. This is Node ${process.versions.node}.`);
  process.exit(1);
}

// Node prints a notice that `node:sqlite` is experimental. It is noise here.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
  if (!String(warning).includes("SQLite is an experimental feature")) emitWarning.call(process, warning, ...rest);
};

const { main } = await import("../src/cli.mjs");
await main(process.argv.slice(2));
