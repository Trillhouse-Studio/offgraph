import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parseRemoteUrl } from "../src/github.mjs";
import { appendAlias, createSandbox } from "./helpers.mjs";

test("enable sends submit and sync to offgraph and everything else to gt; disable undoes it", (t) => {
  const s = createSandbox(t);
  const startup = path.join(s.home, ".zshrc");
  writeFileSync(startup, "export BEFORE=1");
  assert.equal(s.offgraph("enable").code, 0);
  assert.equal(s.offgraph("enable").code, 0);
  assert.equal(readFileSync(startup, "utf8").match(/>>> offgraph >>>/g).length, 1);

  const env = { PATH: `${s.home}/.offgraph/bin:${s.env.PATH}` };
  const gt = (...args) => s.exec("gt", args, { env });
  s.branch("a");
  assert.match(gt("sync", "--help").output, /Usage: gt sync/);
  assert.match(gt("ss", "--help").output, /Usage: gt submit/);
  assert.match(gt("--cwd", s.work, "s", "--help").output, /Usage: gt submit/);
  assert.equal(gt("--version").out, s.gt("--version"));
  assert.match(gt("ls").output, /a/);
  s.write("spaced", "x\n");
  s.git("add", "spaced");
  assert.equal(gt("create", "spaced", "-m", "two words", "--no-interactive").code, 0);
  assert.equal(s.git("log", "-1", "--format=%s"), "two words");

  // Through the wrapper, offgraph must call the real `gt` and not itself.
  s.teammate("main", "new", "new\n");
  const synced = gt("sync");
  assert.equal(synced.code, 0, synced.output);
  assert.match(synced.output, /Restacked a on main/);

  assert.equal(s.offgraph("disable").code, 0);
  assert.equal(readFileSync(startup, "utf8"), "export BEFORE=1\n");
  assert.doesNotMatch(gt("sync", "--help").output, /Usage: gt sync \[options\]/);
});

test("two wrappers on PATH pass a command to the real gt, and do not call each other", (t) => {
  const s = createSandbox(t);
  s.offgraph("enable", "--no-modify-shell");
  const second = path.join(s.root, "second-home");
  s.exec(process.execPath, [new URL("../bin/offgraph.mjs", import.meta.url).pathname, "enable", "--no-modify-shell"], { env: { HOME: second } });
  const env = { PATH: `${s.home}/.offgraph/bin:${second}/.offgraph/bin:${s.env.PATH}` };
  const result = s.exec("perl", ["-e", "alarm 10; exec @ARGV", "gt", "--version"], { env });
  assert.equal(result.code, 0, result.output);
  assert.equal(result.out, s.gt("--version"));
});

test("the wrapper follows the aliases of the user", (t) => {
  const s = createSandbox(t);
  s.offgraph("enable", "--no-modify-shell");
  appendAlias(s, "ship submit --publish");
  appendAlias(s, "s log short");
  const env = { PATH: `${s.home}/.offgraph/bin:${s.env.PATH}` };
  s.branch("a");
  assert.doesNotMatch(s.exec("gt", ["s"], { env }).output, /ready to submit/);
  const result = s.exec("gt", ["ship"], { env });
  assert.equal(result.code, 0, result.output);
  assert.equal(s.github().prs[0].isDraft, false);
});

test("reads each form of remote URL", () => {
  const github = { host: "github.com", owner: "acme", name: "app" };
  for (const url of [
    "git@github.com:acme/app.git",
    "https://github.com/acme/app",
    "https://token@github.com/acme/app.git/",
    "ssh://git@ssh.github.com:443/acme/app.git",
    "git@github.com-work:acme/app.git",
  ]) {
    assert.deepEqual(parseRemoteUrl(url), github, url);
  }
  assert.equal(parseRemoteUrl("git@git.corp.example:acme/app.js.git").host, "git.corp.example");
  assert.equal(parseRemoteUrl("git@git.corp.example:acme/app.js.git").name, "app.js");
});
