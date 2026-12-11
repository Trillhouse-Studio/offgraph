import assert from "node:assert/strict";
import { test } from "node:test";
import { createSandbox } from "./helpers.mjs";

const pr = (sandbox, branch) => sandbox.github().prs.find((candidate) => candidate.branch === branch);

test("submits from the trunk to the current branch, and --stack adds the rest", (t) => {
  const s = createSandbox(t);
  for (const name of ["a", "b", "c"]) s.branch(name);
  s.git("switch", "-q", "b");

  const first = s.offgraph("submit");
  assert.equal(first.code, 0, first.output);
  assert.deepEqual(s.github().prs.map((p) => [p.branch, p.baseRefName, p.isDraft]), [["a", "main", true], ["b", "a", true]]);
  assert.deepEqual(s.github().stacks.map((stack) => stack.prs), [[1, 2]]);
  assert.equal(s.remoteSha("c"), null);

  const second = s.offgraph("submit", "--stack");
  assert.equal(second.code, 0, second.output);
  assert.deepEqual(s.github().stacks.map((stack) => stack.prs), [[1, 2, 3]]);
  assert.match(s.offgraph("submit", "--stack").output, /All PRs are up to date/);
});

test("updates the lower part of a stack whose upper pull requests are open", (t) => {
  const s = createSandbox(t);
  for (const name of ["a", "b", "c"]) s.branch(name);
  assert.equal(s.offgraph("submit").code, 0);
  const oldTop = s.remoteSha("c");
  s.git("switch", "-q", "a");
  s.write("a", "changed\n");
  s.gt("modify", "--all");

  const result = s.offgraph("submit");
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /2 branches above have an open PR/);
  assert.equal(s.remoteSha("a"), s.sha("a"));
  assert.equal(s.remoteSha("c"), oldTop);
});

test("a dry run and `-n` mean what they mean in gt", (t) => {
  const s = createSandbox(t);
  s.branch("a");
  assert.match(s.offgraph("submit", "--dry-run").output, /Dry run complete/);
  assert.equal(s.remoteSha("a"), null);
  assert.equal(s.offgraph("submit", "-n").code, 0);
  assert.equal(s.remoteSha("a"), s.sha("a"));
});

test("--publish marks an open draft as ready", (t) => {
  const s = createSandbox(t);
  s.branch("a");
  s.offgraph("submit");
  assert.equal(pr(s, "a").isDraft, true);
  const result = s.offgraph("submit", "--publish");
  assert.equal(result.code, 0, result.output);
  assert.equal(pr(s, "a").isDraft, false);
});

test("--update-only opens no pull request", (t) => {
  const s = createSandbox(t);
  s.branch("a");
  s.offgraph("submit");
  s.branch("b");
  const result = s.offgraph("submit", "-u");
  assert.equal(result.code, 0, result.output);
  assert.equal(s.github().prs.length, 1);
  assert.equal(s.remoteSha("b"), null);
});

test("does not overwrite a commit that this machine never had, unless forced", (t) => {
  const s = createSandbox(t);
  s.branch("a");
  s.offgraph("submit");
  s.teammate("a", "theirs", "theirs\n");
  const theirs = s.remoteSha("a");
  s.write("a", "mine\n");
  s.gt("modify", "--all");

  const refused = s.offgraph("submit");
  assert.equal(refused.code, 1);
  assert.match(refused.output, /this machine never had/);
  assert.equal(s.remoteSha("a"), theirs);
  assert.equal(s.offgraph("submit", "--force").code, 0);
  assert.equal(s.remoteSha("a"), s.sha("a"));
});

test("refuses a stack that needs a restack, and --restack fixes it", (t) => {
  const s = createSandbox(t);
  s.branch("a");
  s.branch("b");
  s.git("switch", "-q", "a");
  s.write("a", "changed\n");
  s.git("commit", "-qam", "more");
  s.git("switch", "-q", "b");

  const refused = s.offgraph("submit");
  assert.equal(refused.code, 1);
  assert.match(refused.output, /b is not on top of a/);
  assert.equal(s.remoteSha("a"), null);
  const result = s.offgraph("submit", "--restack");
  assert.equal(result.code, 0, result.output);
  assert.equal(s.remoteSha("b"), s.sha("b"));
});

test("stops before any change when GitHub has the stack in another order", (t) => {
  const s = createSandbox(t);
  s.branch("a");
  s.branch("b");
  s.offgraph("submit");
  s.changeGithub((state) => state.stacks[0].prs.reverse());
  s.write("b", "changed\n");
  s.gt("modify", "--all");
  const before = s.remoteSha("b");
  const result = s.offgraph("submit");
  assert.equal(result.code, 1);
  assert.match(result.output, /gh stack unstack 100/);
  assert.equal(s.remoteSha("b"), before);
});

test("names the gt options that it does not support", (t) => {
  const s = createSandbox(t);
  s.branch("a");
  const result = s.offgraph("submit", "--ai", "--reviewers", "sam");
  assert.equal(result.code, 1);
  assert.match(result.output, /does not support --ai, --reviewers|does not support --reviewers, --ai/);
  assert.equal(s.remoteSha("a"), null);
  assert.equal(s.offgraph("submit", "--no-ai", "--no-edit", "--stack=false").code, 0);
});
