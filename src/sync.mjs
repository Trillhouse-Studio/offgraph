// Sync all local stacks with GitHub: update the trunk, delete merged branches,
// take newer versions from GitHub, and restack.
import {
  assertNoGitOperation,
  assertTrunkOnRemote,
  branchesInOtherWorktrees,
  currentBranch,
  fetch,
  git,
  isAncestor,
  localRef,
  reflog,
  remoteName,
  remoteRef,
  sha,
} from "./git.mjs";
import { readPullRequests, readRepo } from "./github.mjs";
import { readGraph } from "./graph.mjs";
import { StackError, gt, tryGt, tryRun } from "./process.mjs";
import { color, confirm, isInteractive, plural, section, self, step, warnList } from "./ui.mjs";

export const SYNC_HELP = `Sync all local stacks with GitHub: update the trunk, delete merged branches,
take newer versions from GitHub, and restack what has no conflicts.

Usage: ${self} sync [options]

  -f, --force       Delete merged branches without a question
  -d, --delete-all  The same as --force
      --no-restack  Do not restack
      --dry-run     Show what would change and stop (this still fetches)
  -h, --help        Show this help

A branch with commits that were never pushed is never deleted or overwritten.`;

const branches = (count) => plural(count, "branch", "branches");

/** Move the local trunk to GitHub's. Never discards a local commit. */
function updateTrunk(trunk, elsewhere, { dryRun }) {
  const local = sha(localRef(trunk));
  const remote = sha(remoteRef(trunk));
  if (local === remote) return step(`${color.green(trunk)} is up to date.`);
  if (!isAncestor(local, remote)) {
    throw new StackError(`Local ${trunk} has commits that GitHub does not have. Move them to a branch first.`);
  }
  if (dryRun) return step(`Would fast-forward ${color.green(trunk)} to ${color.dim(remote.slice(0, 9))}.`);
  if (currentBranch() === trunk) git("merge", "--quiet", "--ff-only", remoteRef(trunk));
  else if (elsewhere.has(trunk)) git("-C", elsewhere.get(trunk), "merge", "--quiet", "--ff-only", remoteRef(trunk));
  else git("update-ref", localRef(trunk), remote, local);
  step(`${color.green(trunk)} fast-forwarded to ${color.dim(remote.slice(0, 9))}.`);
}

/** True when each local commit of the branch is also on GitHub, if only in a rebased form. */
function hasOnlyPushedWork(branch, { pr, pushed, trunk }) {
  const local = sha(localRef(branch));
  if (pushed.has(local) || local === pr.headRefOid || isAncestor(local, pr.headRefOid)) return true;
  const remote = sha(remoteRef(branch));
  if (!remote) return false;
  const range = `${remote}...${local}`;
  const unique = git("rev-list", "--count", "--cherry-pick", "--right-only", range, `^${remoteRef(trunk)}`);
  return unique === "0";
}

/** Do not stand on a branch that goes away. Prefer the next branch of the stack. */
function leaveBranch(graph, deleted, elsewhere) {
  const current = currentBranch();
  if (!deleted.includes(current)) return;
  let above = [current];
  while (above.length > 0 && above.every((branch) => deleted.includes(branch))) above = above.flatMap(graph.childrenOf);
  const target = above.find((branch) => !deleted.includes(branch) && !elsewhere.has(branch)) ?? graph.trunk;
  const isTaken = elsewhere.has(target);
  git("switch", "--quiet", ...(isTaken ? ["--detach", localRef(target)] : [target]));
  step(`Checked out ${color.cyan(target)}${isTaken ? " (detached: another worktree has it)" : ""}.`);
}

/** Top first: `gt` gives the children of each deleted branch to its parent. */
function deleteBranches(graph, merged) {
  const ancestors = (branch) => {
    const parent = graph.parents.get(branch);
    return graph.parents.has(parent) ? [parent, ...ancestors(parent)] : [];
  };
  const left = new Set(merged);
  for (const branch of merged.toSorted((a, b) => ancestors(b).length - ancestors(a).length)) {
    if (!left.has(branch)) continue;
    // Each `gt` call takes a second or more, so delete a merged line in one call.
    const below = ancestors(branch);
    const isWholeLineMerged = below.length > 0 && below.every((lower) => left.has(lower));
    gt("delete", branch, "--force", ...(isWholeLineMerged ? ["--downstack"] : []));
    for (const name of isWholeLineMerged ? [branch, ...below] : [branch]) left.delete(name);
  }
}

async function deleteMergedBranches(graph, context, options) {
  const { pullRequests, pushed, elsewhere } = context;
  const { trunk } = graph;
  const problems = [];
  const merged = [];
  for (const [branch, pr] of pullRequests) {
    if (pr.state !== "MERGED") continue;
    const isInTrunk = pr.mergeCommit && isAncestor(pr.mergeCommit.oid, remoteRef(trunk));
    const isSafe = hasOnlyPushedWork(branch, { pr, pushed: pushed.get(branch), trunk });
    if (!isInTrunk) problems.push([branch, `#${pr.number} merged into ${pr.baseRefName}, not ${trunk}`]);
    else if (elsewhere.has(branch)) problems.push([branch, `checked out in ${elsewhere.get(branch)}`]);
    else if (!isSafe) problems.push([branch, "has commits that were never pushed"]);
    else merged.push(branch);
  }

  if (merged.length === 0) step("No merged branches to delete.");
  for (const branch of merged) {
    const detail = `#${pullRequests.get(branch).number} at ${sha(localRef(branch)).slice(0, 9)}`;
    step(`▸ ${color.red(branch)}  ${color.dim(detail)}`);
  }
  if (merged.length > 0 && !options.dryRun) {
    const question = `Delete ${plural(merged.length, "merged branch", "merged branches")}?`;
    const isConfirmed = options.deleteMerged || (isInteractive() && (await confirm(question)));
    if (isConfirmed) {
      leaveBranch(graph, merged, elsewhere);
      deleteBranches(graph, merged);
      step(`Deleted ${branches(merged.length)}.`);
    } else step(isInteractive() ? "Kept them." : "Kept them. Pass --force to delete them.");
  }
  warnList("Merged, but not deleted:", problems);
}

/** Take GitHub's version of each branch that a teammate, or GitHub itself, changed. */
function pullBranches(graph, context, { dryRun }) {
  const { pullRequests, pushed, elsewhere } = context;
  const { trunk } = graph;
  const diverged = [];
  const taken = [];
  let current = 0;
  for (const branch of graph.parents.keys()) {
    const pr = pullRequests.get(branch);
    const local = sha(localRef(branch));
    const remote = sha(remoteRef(branch));
    if (pr?.state !== "OPEN" || !remote) continue;
    const hasNothingNew = remote === local || isAncestor(remote, local) || reflog(localRef(branch)).has(remote);
    if (hasNothingNew) {
      current += 1;
      continue;
    }
    if (elsewhere.has(branch)) taken.push([branch, elsewhere.get(branch)]);
    else if (!hasOnlyPushedWork(branch, { pr, pushed: pushed.get(branch), trunk })) diverged.push([branch, `#${pr.number}`]);
    else if (dryRun) step(`Would sync ${color.green(branch)} ${color.dim(`#${pr.number}`)} from remote.`);
    else {
      // `--keep` stops if an uncommitted change would be lost.
      if (currentBranch() === branch) git("reset", "--quiet", "--keep", remote);
      else git("update-ref", "-m", "offgraph sync: take the remote version", localRef(branch), remote);
      // `gt` still records the old base, and would replay the commits of the parent.
      const parent = graph.parents.get(branch);
      if (isAncestor(localRef(parent), remote)) gt("track", branch, "--parent", parent);
      step(`Synced ${color.green(branch)} ${color.dim(`#${pr.number}`)} from remote ${color.dim(`(was ${local.slice(0, 9)})`)}.`);
    }
  }
  if (current > 0) step(color.dim(`${branches(current)} already up to date with remote.`));
  const hasOpenPr = [...graph.parents.keys()].some((branch) => pullRequests.get(branch)?.state === "OPEN");
  if (!hasOpenPr) step("No branches with an open PR.");
  warnList("Newer on GitHub, but checked out in another worktree:", taken);
  warnList(
    "Changed both here and on GitHub:",
    diverged,
    `On the branch, take GitHub's version with ${color.cyan(`git reset --keep ${remoteName()}/<branch>`)}, or keep yours with ${color.cyan(`${self} submit --force`)}.`,
  );
}

/** The commit that a restack would make, or null for a conflict. Touches no branch or file. */
function simulateRestack(branch, parentTip, base) {
  const merge = tryRun("git", ["merge-tree", "--write-tree", "--no-messages", `--merge-base=${base}`, parentTip, localRef(branch)]);
  return merge.ok ? git("commit-tree", merge.out.split("\n")[0], "-p", parentTip, "-m", "simulated restack") : null;
}

/** Find which branches restack cleanly, so that `gt` runs once per stack and never stops halfway. */
function planRestack(graph, elsewhere) {
  const plan = { lines: [], conflicts: [], taken: [] };
  const visit = (parent, parentTip, line) => {
    const children = graph.childrenOf(parent).flatMap((branch) => {
      const local = sha(localRef(branch));
      if (isAncestor(parentTip, local)) return [{ branch, tip: local, line }];
      if (elsewhere.has(branch)) {
        plan.taken.push([branch, elsewhere.get(branch)]);
        return [];
      }
      const tip = simulateRestack(branch, parentTip, graph.bases.get(branch));
      if (!tip) plan.conflicts.push([branch]);
      return tip ? [{ branch, tip, line: [...line, branch] }] : [];
    });
    if (children.length === 0 && line.length > 0) plan.lines.push(line);
    for (const child of children) visit(child.branch, child.tip, child.line);
  };
  visit(graph.trunk, sha(localRef(graph.trunk)), []);
  return plan;
}

function restackAll(graph, elsewhere) {
  const { lines, conflicts, taken } = planRestack(graph, elsewhere);
  const done = new Set();
  for (const line of lines) {
    const result = tryGt("restack", "--branch", line.at(-1), "--downstack");
    if (!result.ok) tryGt("abort", "--force");
    for (const branch of line) {
      if (done.has(branch)) continue;
      done.add(branch);
      const parent = graph.parents.get(branch);
      const isRestacked = isAncestor(localRef(parent), localRef(branch));
      if (!isRestacked) {
        conflicts.push([branch]);
        break;
      }
      step(`Restacked ${color.green(branch)} on ${color.cyan(parent)}.`);
    }
  }
  if (done.size + conflicts.length + taken.length === 0) step("Nothing to restack.");
  warnList("Not restacked, checked out in another worktree:", taken);
  warnList("Could not restack cleanly:", conflicts, `Check one out and resolve its conflicts with ${color.cyan("gt restack")}.`);
}

export async function sync(values) {
  const options = { dryRun: values["dry-run"], deleteMerged: values.force || values["delete-all"] };
  assertNoGitOperation();
  const graph = readGraph();
  const tracked = [...graph.parents.keys()];
  const elsewhere = branchesInOtherWorktrees();

  section("🌲 Fetching branches from remote...");
  // Read what was pushed before the fetch: a prune drops the log of a branch
  // that GitHub deleted.
  const pushed = new Map(tracked.map((branch) => [branch, reflog(remoteRef(branch))]));
  fetch(options);
  assertTrunkOnRemote(graph.trunk);
  const context = { pullRequests: readPullRequests(readRepo(), tracked), pushed, elsewhere };
  updateTrunk(graph.trunk, elsewhere, options);

  section("🧹 Cleaning up merged branches...");
  await deleteMergedBranches(graph, context, options);

  section("🔄 Syncing branches...");
  pullBranches(readGraph(), context, options);

  const willRestack = values.restack !== false;
  if (options.dryRun) return step(`\n✅ Dry run complete.${willRestack ? color.dim(" A real run also restacks all stacks.") : ""}`);
  if (!willRestack) return;
  section("🥞 Restacking branches...");
  restackAll(readGraph(), elsewhere);
}
