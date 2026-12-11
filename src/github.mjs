import { git, remoteName } from "./git.mjs";
import { StackError, run, tryRun } from "./process.mjs";

/** Reads the host, owner and name from a remote URL in SSH, SCP or HTTPS form. */
export function parseRemoteUrl(url) {
  const match = url.match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^:/]+)(?::\d+)?[:/](?:.*\/)?([^/:]+)\/([^/]+?)(?:\.git)?\/?$/i);
  if (!match) return null;
  const [, rawHost, owner, name] = match;
  // `ssh.github.com` and SSH aliases such as `github.com-work` are github.com.
  const isGithubDotCom = /^(ssh\.)?github\.com(-.+)?$/i.test(rawHost);
  return { host: isGithubDotCom ? "github.com" : rawHost, owner, name };
}

export function readRepo() {
  const url = git("remote", "get-url", remoteName());
  const repo = parseRemoteUrl(url);
  if (!repo) throw new StackError(`Cannot read the GitHub repo from ${url}.`);
  return repo;
}

const ghEnv = (repo) => ({ env: { ...process.env, GH_HOST: repo.host } });
export const gh = (repo, ...args) => run("gh", args, ghEnv(repo));
export const tryGh = (repo, ...args) => tryRun("gh", args, ghEnv(repo));

/** Branch name → its open pull request, or else its newest one. */
export function readPullRequests(repo, branches) {
  const result = new Map();
  const size = 40;
  for (let start = 0; start < branches.length; start += size) {
    const batch = branches.slice(start, start + size);
    const fields = "number url title state isDraft isCrossRepository baseRefName headRefOid mergeCommit { oid }";
    const selections = batch.map(
      (branch, index) =>
        `b${index}: pullRequests(headRefName: ${JSON.stringify(branch)}, first: 10, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ${fields} } }`,
    );
    const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${selections.join("\n")} } }`;
    const output = gh(repo, "api", "graphql", "-f", `owner=${repo.owner}`, "-f", `name=${repo.name}`, "-f", `query=${query}`);
    const { repository } = JSON.parse(output).data;
    batch.forEach((branch, index) => {
      const own = repository[`b${index}`].nodes.filter((pr) => !pr.isCrossRepository);
      const pr = own.find((candidate) => candidate.state === "OPEN") ?? own[0];
      if (pr) result.set(branch, pr);
    });
  }
  return result;
}

export function readGithubStacks(repo) {
  const result = tryGh(repo, "api", "--paginate", "--slurp", `repos/${repo.owner}/${repo.name}/stacks?per_page=100`);
  if (!result.ok) throw new StackError(`Could not read the GitHub stacks:\n${result.err}`);
  return JSON.parse(result.out).flat();
}

export function setBase(repo, pr, base) {
  gh(repo, "api", "--silent", "-X", "PATCH", `repos/${repo.owner}/${repo.name}/pulls/${pr.number}`, "-f", `base=${base}`);
}
