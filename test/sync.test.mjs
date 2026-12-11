import assert from "node:assert/strict";
import { test } from "node:test";
import { createSandbox } from "./helpers.mjs";

test("deletes a merged branch and restacks the one above", (t) => {
  const s = createSandbox(t);
  s.branch("a");
  s.branch("b");
  s.offgraph("submit");
  s.mergeOnGithub("a");
  s.git("switch", "-q", "a");

  const kept = s.offgraph("sync", "--dry-run");
  assert.equal(kept.code, 0, kept.output);
  assert.ok(s.hasBranch("a"));
  const result = s.offgraph("sync", "--force");
  assert.equal(result.code, 0, result.output);
  assert.equal(s.hasBranch("a"), false);
  assert.equal(s.git("branch", "--show-current"), "b");
  assert.equal(s.sha("main"), s.remoteSha("main"));
  assert.equal(s.sha("b~1"), s.sha("main"));
  const submitted = s.offgraph("submit");
  assert.equal(submitted.code, 0, submitted.output);
  assert.equal(s.remoteSha("b"), s.sha("b"));
});

test("keeps merged branches when it cannot ask, and still finishes", (t) => {
  const s = createSandbox(t);
  s.branch("a");
  s.offgraph("submit");
  s.mergeOnGithub("a");
  const result = s.offgraph("sync");
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /Pass --force to delete them/);
  assert.ok(s.hasBranch("a"));
});

test("never deletes a merged branch that has commits nobody pushed", (t) => {
  const s = createSandbox(t);
  s.branch("a");
  s.offgraph("submit");
  s.mergeOnGithub("a");
  s.write("extra", "extra\n");
  s.git("add", "extra");
  s.git("commit", "-qm", "not pushed");
  const result = s.offgraph("sync", "--force");
  assert.match(result.output, /never pushed/);
  assert.equal(s.git("show", "a:extra"), "extra");
});

test("takes a newer version from GitHub, but never over local work", (t) => {
  const s = createSandbox(t);
  s.branch("a");
  s.offgraph("submit");
  s.teammate("a", "one", "one\n");
  const taken = s.offgraph("sync");
  assert.equal(taken.code, 0, taken.output);
  assert.equal(s.sha("a"), s.remoteSha("a"));

  s.teammate("a", "two", "two\n");
  s.write("a", "mine\n");
  s.git("commit", "-qam", "mine");
  const mine = s.sha("a");
  assert.match(s.offgraph("sync", "--force").output, /Changed both here and on GitHub/);
  assert.equal(s.sha("a"), mine);
});

test("leaves a branch alone when its restack has a conflict, and restacks the others", (t) => {
  const s = createSandbox(t);
  s.branch("bad", { file: "shared", text: "branch" });
  s.git("switch", "-q", "main");
  s.branch("good");
  s.teammate("main", "shared", "trunk\n");
  const bad = s.sha("bad");
  const result = s.offgraph("sync");
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /Could not restack cleanly:\n▸ bad/);
  assert.equal(s.sha("bad"), bad);
  assert.equal(s.sha("good~1"), s.sha("main"));
  assert.equal(s.git("status", "--porcelain"), "");
});

test("does not touch a branch that another worktree has checked out", (t) => {
  const s = createSandbox(t);
  s.branch("a");
  s.git("switch", "-q", "main");
  s.git("worktree", "add", "-q", `${s.root}/other`, "a");
  s.teammate("main", "new", "new\n");
  const before = s.sha("a");
  const result = s.offgraph("sync");
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /checked out in another worktree/);
  assert.equal(s.sha("a"), before);
});

test("refuses to drop commits from the local trunk", (t) => {
  const s = createSandbox(t);
  s.git("commit", "-q", "--allow-empty", "-m", "local only");
  const local = s.sha("main");
  s.teammate("main", "new", "new\n");
  const result = s.offgraph("sync", "--force");
  assert.equal(result.code, 1);
  assert.equal(s.sha("main"), local);
});
