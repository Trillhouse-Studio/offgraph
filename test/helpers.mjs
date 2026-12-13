import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../bin/offgraph.mjs", import.meta.url));
const FAKE_BIN = fileURLToPath(new URL("./fake-bin", import.meta.url));

/** A clone with its own home folder, a local remote, the real `gt` and a fake `gh`. */
export function createSandbox(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "offgraph-")));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const home = path.join(root, "home");
  const remote = path.join(root, "acme", "app.git");
  const work = path.join(root, "work");
  const url = "git@github.com:acme/app.git";
  const stateFile = path.join(root, "gh.json");
  mkdirSync(home);
  writeFileSync(stateFile, JSON.stringify({ prs: [], stacks: [], calls: [] }));

  const env = {
    // Leave out a wrapper that `offgraph enable` installed on this machine.
    PATH: [FAKE_BIN, ...process.env.PATH.split(":").filter((directory) => !directory.endsWith("/.offgraph/bin"))].join(":"),
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    SHELL: "/bin/zsh",
    NO_COLOR: "1",
    FAKE_GH_STATE: stateFile,
    FAKE_REMOTE: remote,
    FAKE_SSH_ROOT: root,
    GIT_SSH_COMMAND: path.join(FAKE_BIN, "fake-ssh"),
    GIT_SSH_VARIANT: "ssh",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const exec = (command, args, options = {}) => {
    const result = spawnSync(command, args, { cwd: work, env: { ...env, ...options.env }, encoding: "utf8" });
    if (result.error) throw result.error;
    return { code: result.status, output: `${result.stdout}${result.stderr}`, out: result.stdout.trim() };
  };
  const must = (command, args, options) => {
    const result = exec(command, args, options);
    if (result.code !== 0) throw new Error(`${command} ${args.join(" ")}\n${result.output}`);
    return result.out;
  };

  const sandbox = {
    root,
    home,
    work,
    env,
    exec,
    git: (...args) => must("git", args),
    gt: (...args) => must("gt", [...args, "--no-interactive"]),
    offgraph: (...args) => exec(process.execPath, [CLI, ...args]),
    sha: (ref) => must("git", ["rev-parse", ref]),
    remoteSha: (branch) => exec("git", ["--git-dir", remote, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).out || null,
    hasBranch: (branch) => exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).code === 0,
    github: () => JSON.parse(readFileSync(stateFile, "utf8")),
    changeGithub(change) {
      const state = sandbox.github();
      change(state);
      writeFileSync(stateFile, JSON.stringify(state));
    },
    /** Add a branch with one commit on top of the current branch. */
    branch(name, { file = name, text = name } = {}) {
      writeFileSync(path.join(work, file), `${text}\n`);
      sandbox.git("add", file);
      sandbox.gt("create", name, "-m", `feat: ${name}`);
    },
    write: (file, text) => writeFileSync(path.join(work, file), text),
    /** Commit in a second clone, as a teammate, and push. */
    teammate(branch, file, text) {
      const clone = path.join(root, "teammate");
      rmSync(clone, { recursive: true, force: true });
      must("git", ["clone", "--quiet", "--branch", branch, url, clone]);
      writeFileSync(path.join(clone, file), text);
      must("git", ["-C", clone, "add", "."]);
      must("git", ["-C", clone, "commit", "--quiet", "-m", `teammate: ${file}`]);
      must("git", ["-C", clone, "push", "--quiet", "origin", branch]);
    },
    /** Squash-merge a pull request into main and delete its branch, as GitHub does. */
    mergeOnGithub(branch) {
      const clone = path.join(root, "merge");
      rmSync(clone, { recursive: true, force: true });
      must("git", ["clone", "--quiet", "--branch", "main", url, clone]);
      const head = sandbox.remoteSha(branch);
      must("git", ["-C", clone, "merge", "--quiet", "--squash", `origin/${branch}`]);
      must("git", ["-C", clone, "commit", "--quiet", "-m", `merge ${branch}`]);
      must("git", ["-C", clone, "push", "--quiet", "origin", "main", `:refs/heads/${branch}`]);
      const oid = must("git", ["-C", clone, "rev-parse", "HEAD"]);
      sandbox.changeGithub((state) => {
        const merged = state.prs.find((pr) => pr.branch === branch);
        Object.assign(merged, { state: "MERGED", headRefOid: head, mergeCommit: { oid } });
        for (const pr of state.prs) if (pr.baseRefName === branch) pr.baseRefName = merged.baseRefName;
      });
    },
  };

  writeFileSync(path.join(home, ".gitconfig"), "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
  mkdirSync(work);
  must("git", ["init", "--quiet", "--bare", remote]);
  must("git", ["init", "--quiet"]);
  must("git", ["remote", "add", "origin", url]);
  must("git", ["commit", "--quiet", "--allow-empty", "-m", "init"]);
  must("git", ["push", "--quiet", "-u", "origin", "main"]);
  sandbox.gt("init", "--trunk", "main");
  return sandbox;
}

export function appendAlias(sandbox, line) {
  const directory = path.join(sandbox.env.XDG_CONFIG_HOME, "graphite");
  mkdirSync(directory, { recursive: true });
  appendFileSync(path.join(directory, "aliases"), `${line}\n`);
}
