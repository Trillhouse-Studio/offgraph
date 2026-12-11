import { existsSync } from "node:fs";
import path from "node:path";
import { StackError, lines, run, tryRun } from "./process.mjs";

export const git = (...args) => run("git", args);
export const gitOk = (...args) => tryRun("git", args).ok;

let remote;
/** The remote that holds the pull requests. Change it with `git config offgraph.remote <name>`. */
export function remoteName() {
  remote ??= tryRun("git", ["config", "offgraph.remote"]).out || "origin";
  return remote;
}

export const localRef = (branch) => `refs/heads/${branch}`;
export const remoteRef = (branch) => `refs/remotes/${remoteName()}/${branch}`;
export const sha = (ref) => tryRun("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).out || null;
export const isAncestor = (older, newer) => gitOk("merge-base", "--is-ancestor", older, newer);
export const countCommits = (from, to) => Number(git("rev-list", "--count", `${from}..${to}`));
export const currentBranch = () => git("branch", "--show-current") || null;

/** Every commit that a ref pointed to, as far as Git remembers. */
export function reflog(ref) {
  return new Set(lines(tryRun("git", ["reflog", "show", "--format=%H", ref, "--"]).out));
}

/** A dry run does not prune: pruning a ref also deletes its reflog, which a later sync reads. */
export function fetch({ dryRun }) {
  git("fetch", "--quiet", ...(dryRun ? [] : ["--prune"]), remoteName());
}

export function assertTrunkOnRemote(trunk) {
  if (!sha(remoteRef(trunk))) throw new StackError(`${remoteName()} has no branch ${trunk}. Push it first.`);
}

/** Branch name → path, for each branch that another worktree has checked out. */
export function branchesInOtherWorktrees() {
  const here = git("rev-parse", "--show-toplevel");
  const result = new Map();
  for (const block of git("worktree", "list", "--porcelain").split("\n\n")) {
    const directory = block.match(/^worktree (.+)$/m)?.[1];
    const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
    if (branch && directory !== here) result.set(branch, directory);
  }
  return result;
}

export function assertNoGitOperation() {
  const inProgress = ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD"].some((name) =>
    existsSync(path.resolve(git("rev-parse", "--git-path", name))),
  );
  if (inProgress) {
    throw new StackError("A rebase or merge is in progress. Finish it with `gt continue`, or stop it with `gt abort`.");
  }
}
