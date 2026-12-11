// Push the current stack and open, update and link its pull requests.
import {
  assertNoGitOperation,
  assertTrunkOnRemote,
  countCommits,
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
import { gh, readGithubStacks, readPullRequests, readRepo, setBase, tryGh } from "./github.mjs";
import { readGraph, stackOf } from "./graph.mjs";
import { StackError, tryGt, tryRun } from "./process.mjs";
import { color, confirm, isInteractive, plural, section, self, step } from "./ui.mjs";

export const SUBMIT_HELP = `Push the current stack to GitHub and open or update its pull requests.
Submits the branches from the trunk up to the current branch.

Usage: ${self} submit [options]

  -s, --stack        Also submit the branches above the current one
      --no-stack     Do not ask about the branches above
  -d, --draft        Open new pull requests as drafts (default)
  -p, --publish      Open new pull requests as ready, and mark drafts as ready
  -u, --update-only  Only update branches that have an open pull request
      --restack      Restack the branches first
  -c, --confirm      Show the plan and ask before any change
      --dry-run      Show the plan and stop
  -f, --force        Overwrite remote commits that this machine never had
      --branch       Submit the stack of this branch (default: the current one)
      --no-verify    Skip the pre-push hook
  -h, --help         Show this help`;

const isOpen = (entry) => entry.pr?.state === "OPEN";

/** How the local branch compares to the one on GitHub. */
function comparePush(branch) {
  const local = sha(localRef(branch));
  const remote = sha(remoteRef(branch));
  if (!remote) return "new";
  if (remote === local) return "same";
  const isOwnOldVersion = isAncestor(remote, local) || reflog(localRef(branch)).has(remote);
  return isOwnOldVersion ? "changed" : "foreign";
}

/**
 * The GitHub stack that already holds pull requests of this line, if it can
 * grow to match the local one. `line` is the full local stack, because a submit
 * of only its lower part must still accept the pull requests above.
 */
export function findGithubStack(stacks, line) {
  const numbers = line.filter(isOpen).map((entry) => entry.pr.number);
  const matches = stacks.filter((stack) =>
    stack.pull_requests.some((pr) => pr.state === "open" && numbers.includes(pr.number)),
  );
  if (matches.length === 0) return null;
  const unstack = matches.map((stack) => `gh stack unstack ${stack.number}`).join(" && ");
  if (matches.length > 1) {
    throw new StackError(`These pull requests are in ${matches.length} GitHub stacks. Run \`${unstack}\`, then submit again.`);
  }

  const [stack] = matches;
  const open = stack.pull_requests.filter((pr) => pr.state === "open").map((pr) => pr.number);
  const onlyGrowsAtTheTop = open.every((number, index) => line[index]?.pr?.number === number);
  if (!onlyGrowsAtTheTop) {
    const list = open.map((number) => `#${number}`).join(" → ");
    throw new StackError(
      `GitHub has this stack as ${list}, and the local order is different.\nGitHub can only add to the top. Run \`${unstack}\`, then submit again.`,
    );
  }
  return { number: stack.number, members: new Set(open) };
}

function findProblems(entries, trunk, { force }) {
  const problems = [];
  for (const { branch, parent, pr, push } of entries) {
    const needsRestack = parent !== trunk && !isAncestor(localRef(parent), localRef(branch));
    const base = parent === trunk ? remoteRef(trunk) : localRef(parent);
    if (pr?.state === "MERGED") problems.push(`${branch}: #${pr.number} is merged. Run \`${self} sync\`.`);
    else if (needsRestack) problems.push(`${branch} is not on top of ${parent}. Run \`gt restack\`, or submit with --restack.`);
    else if (countCommits(base, localRef(branch)) === 0) problems.push(`${branch} has no commits of its own.`);
    if (push === "foreign" && !force) {
      problems.push(`${branch}: GitHub has commits that this machine never had. Run \`${self} sync\`, or overwrite them with --force.`);
    }
  }
  return problems;
}

function describe(entry, { isLinked, publish }) {
  const { parent, pr, push } = entry;
  if (!isOpen(entry)) return color.green(publish ? "Create" : "Create draft");
  const changes = [];
  if (push === "foreign") changes.push(color.red("Overwrite remote commits"));
  else if (push !== "same") changes.push("Update code");
  if (pr.baseRefName !== parent) changes.push(`Change base to ${parent}`);
  if (publish && pr.isDraft) changes.push("Publish");
  if (!isLinked) changes.push("Link");
  return changes.length > 0 ? changes.join(", ") : null;
}

function pushBranches(entries, { verify }) {
  const changed = entries.filter((entry) => entry.push !== "same").map((entry) => entry.branch);
  if (changed.length === 0) return step("Nothing to push.");
  const leases = changed.map((branch) => `--force-with-lease=${localRef(branch)}:${sha(remoteRef(branch)) ?? ""}`);
  const refspecs = changed.map((branch) => `${localRef(branch)}:${localRef(branch)}`);
  const hooks = verify === false ? ["--no-verify"] : [];
  const args = ["push", "--quiet", "--atomic", ...hooks, ...leases, remoteName(), ...refspecs];
  // `gh stack` sends this option with each force-push of a stack, so do the same.
  const result = tryRun("git", ["-c", "push.pushOption=pull.stacked", ...args], { env: { ...process.env, LC_ALL: "C" } });
  const needsPlainPush = !result.ok && result.err.includes("does not support push options");
  if (needsPlainPush) git(...args);
  else if (!result.ok) throw new StackError(`The push failed:\n${result.err}`);
  step(`Pushed ${plural(changed.length, "branch", "branches")}.`);
}

function createPullRequest(repo, { branch, parent }, trunk, { publish }) {
  const base = parent === trunk ? remoteRef(trunk) : localRef(parent);
  const first = git("rev-list", "--reverse", `${base}..${localRef(branch)}`).split("\n")[0];
  const title = git("log", "-1", "--format=%s", first);
  const body = git("log", "-1", "--format=%b", first)
    .split("\n")
    .filter((line) => !/^co-authored-by:/i.test(line))
    .join("\n")
    .trim();
  const args = ["pr", "create", "--repo", `${repo.host}/${repo.owner}/${repo.name}`, "--head", branch, "--base", parent];
  const url = gh(repo, ...args, "--title", title, "--body", body, ...(publish ? [] : ["--draft"])).split("\n").at(-1);
  return { number: Number(url.split("/").at(-1)), url, title, state: "OPEN", isDraft: !publish, baseRefName: parent };
}

/** Links the pull requests and returns the number of their GitHub stack, or null when there is none. */
function linkStack(repo, entries, githubStack) {
  const numbers = entries.map((entry) => entry.pr.number);
  const isLinked = numbers.every((number) => githubStack?.members.has(number));
  if (isLinked || numbers.length < 2) return githubStack?.number ?? null;
  // Pull request numbers only: with a branch name, `link` would push it again.
  const target = githubStack ? [String(githubStack.number)] : [];
  const result = tryGh(repo, "stack", "link", ...target, ...numbers.map(String));
  if (!result.ok) {
    throw new StackError(
      `The branches are pushed and the pull requests are open, but GitHub did not link them:\n${result.err || result.out}`,
    );
  }
  step(`Linked ${plural(numbers.length, "PR")} as a GitHub stack.`);
  return githubStack?.number ?? findGithubStack(readGithubStacks(repo), entries)?.number ?? null;
}

function printStackLink(repo, number) {
  if (number) step(`\n🔗 View your stack: ${color.cyan(`https://${repo.host}/${repo.owner}/${repo.name}/stack/${number}`)}`);
}

function restack(branches) {
  const result = tryGt("restack", "--branch", branches.at(-1), "--downstack");
  if (result.ok) return;
  tryGt("abort", "--force");
  throw new StackError(`Could not restack without conflicts. Run \`gt restack\` to resolve them.\n${result.err || result.out}`);
}

/** Which branches above the current one to include, as `gt submit` does. */
async function includeAbove(above, pullRequests, options) {
  if (above.length === 0 || options.stack === false) return [];
  if (options.stack) return above;
  const submitted = above.filter((branch) => pullRequests.get(branch)?.state === "OPEN");
  if (submitted.length === 0) return [];
  const note = `${plural(submitted.length, "branch", "branches")} above ${submitted.length === 1 ? "has" : "have"} an open PR`;
  if (!isInteractive()) {
    step(color.dim(`${note}. Not included: pass --stack to submit them too.`));
    return [];
  }
  const isConfirmed = await confirm(`${note}. Submit ${submitted.length === 1 ? "it" : "them"} too?`);
  return isConfirmed ? above.slice(0, above.indexOf(submitted.at(-1)) + 1) : [];
}

/** With --update-only, the lower branches that have an open pull request. */
function onlyOpen(entries) {
  const firstWithout = entries.findIndex((entry) => !isOpen(entry));
  if (firstWithout === -1) return entries;
  const hasOpenAbove = entries.slice(firstWithout).some(isOpen);
  if (hasOpenAbove) {
    throw new StackError(`${entries[firstWithout].branch} has no open pull request, but a branch above it has. Submit without --update-only.`);
  }
  return entries.slice(0, firstWithout);
}

export async function submit(options) {
  if (options.draft && options.publish) throw new StackError("Use --draft or --publish, not both.");
  const dryRun = options["dry-run"];
  assertNoGitOperation();
  const graph = readGraph();
  const { trunk } = graph;
  const start = options.branch ?? currentBranch();
  if (!start || start === trunk) throw new StackError("Check out a branch of the stack first, with `gt checkout`.");
  const { below, above, fork } = stackOf(graph, start);
  const line = [...below, ...above];

  if (line.length > 1 && !tryRun("gh", ["stack", "--version"]).ok) {
    throw new StackError("The GitHub stack extension is missing. Run `gh extension install github/gh-stack`.");
  }

  section("🥞 Validating that this stack is ready to submit...");
  fetch({ dryRun });
  assertTrunkOnRemote(trunk);
  const repo = readRepo();
  const pullRequests = readPullRequests(repo, line);
  const selected = new Set([...below, ...(await includeAbove(above, pullRequests, options))]);
  if (options.restack && !dryRun) restack([...selected]);

  const lineEntries = line.map((branch) => ({
    branch,
    parent: graph.parents.get(branch),
    pr: pullRequests.get(branch),
    push: comparePush(branch),
  }));
  const submitted = lineEntries.filter((entry) => selected.has(entry.branch));
  if (submitted.every((entry) => entry.pr?.state === "MERGED")) {
    throw new StackError(`Every pull request here is merged. Run \`${self} sync\` to clean up.`);
  }
  const entries = options["update-only"] ? onlyOpen(submitted) : submitted;
  if (entries.length === 0) return step("No branch has an open pull request. Nothing to update.");

  const problems = findProblems(entries, trunk, options);
  if (problems.length > 0) throw new StackError(`Cannot submit this stack:\n${problems.map((text) => `  - ${text}`).join("\n")}`);
  const githubStack = line.length > 1 ? findGithubStack(readGithubStacks(repo), lineEntries) : null;

  if (options.stack && fork.length > 0) {
    step(color.yellow(`The stack splits above ${line.at(-1)}. GitHub stacks are one line, so these are not included: ${fork.join(", ")}`));
  }
  const behind = countCommits(localRef(entries[0].branch), remoteRef(trunk));
  if (behind > 0) step(color.dim(`${plural(behind, "commit")} behind ${trunk}. Run \`${self} sync\` to update.`));

  section("📝 Preparing to submit PRs for the following branches...");
  for (const entry of entries) {
    const isLinked = entries.length === 1 || Boolean(githubStack?.members.has(entry.pr?.number));
    entry.action = describe(entry, { isLinked, publish: options.publish });
    const number = isOpen(entry) ? color.dim(` #${entry.pr.number}`) : "";
    step(`▸ ${color.cyan(entry.branch)}${number} (${entry.action ?? color.dim("No changes")})`);
  }
  if (entries.every((entry) => !entry.action)) {
    step("\n✅ All PRs are up to date.");
    return printStackLink(repo, githubStack?.number);
  }
  if (dryRun) return step("\n✅ Dry run complete.");
  if (options.confirm && isInteractive() && !(await confirm("Submit?"))) return step("Stopped. Nothing is pushed.");

  // GitHub marks a pull request as merged when a push puts its head inside its
  // base. A reordered stack can do that, so park the changed ones on the trunk.
  const rebased = entries.filter((entry) => isOpen(entry) && entry.pr.baseRefName !== entry.parent);
  for (const { pr } of rebased) {
    if (pr.baseRefName !== trunk) setBase(repo, pr, trunk);
  }
  section("🚀 Pushing branches to remote...");
  pushBranches(entries, options);

  section("📨 Creating/updating PRs...");
  for (const { pr, parent } of rebased) {
    if (parent !== trunk) setBase(repo, pr, parent);
  }
  for (const entry of entries) {
    const isNew = !isOpen(entry);
    if (isNew) entry.pr = createPullRequest(repo, entry, trunk, options);
    else if (options.publish && entry.pr.isDraft) gh(repo, "pr", "ready", entry.pr.url);
    const result = isNew ? color.green("created") : entry.action ? "updated" : "no changes";
    step(`${color.cyan(entry.branch)}: ${entry.pr.url} (${result})`);
  }
  printStackLink(repo, linkStack(repo, entries, githubStack));
}
