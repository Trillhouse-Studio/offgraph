import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { git } from "./git.mjs";
import { StackError, lines } from "./process.mjs";

const NOT_SET_UP = "`gt` is not set up in this repo. Run `gt init`.";

/**
 * The branches that `gt` tracks. `gt` can print the parent of only the
 * checked-out branch, so this reads its local database. The format is private
 * to `gt`: if an upgrade changes it, this is the only file to fix.
 */
export function readGraph() {
  const directory = path.resolve(git("rev-parse", "--git-common-dir"));
  const file = path.join(directory, ".graphite_metadata.db");
  if (!existsSync(file)) throw new StackError(NOT_SET_UP);
  let rows;
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    rows = db
      .prepare(
        "select branch_name as name, parent_branch_name as parent, parent_branch_revision as base, validation_result as status from branch_metadata",
      )
      .all();
    db.close();
  } catch (error) {
    throw new StackError(
      `Could not read the \`gt\` data (${error.message}).\nA \`gt\` upgrade may have changed its format. Run \`offgraph doctor\`, and look for a newer offgraph.`,
    );
  }

  const trunks = rows.filter((row) => row.status === "TRUNK").map((row) => row.name);
  const trunk = trunks.length > 1 ? mainTrunk(directory, trunks) : trunks[0];
  if (!trunk) throw new StackError(NOT_SET_UP);

  const local = new Set(lines(git("for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads")));
  const tracked = rows.filter((row) => row.status === "VALID" && row.parent && local.has(row.name));
  const parents = new Map(tracked.map((row) => [row.name, row.parent]));
  const bases = new Map(tracked.map((row) => [row.name, row.base]));
  const childrenOf = (branch) => [...parents].filter(([, parent]) => parent === branch).map(([name]) => name);
  return { trunk, parents, bases, childrenOf };
}

function mainTrunk(directory, trunks) {
  try {
    const { trunk } = JSON.parse(readFileSync(path.join(directory, ".graphite_repo_config"), "utf8"));
    if (trunks.includes(trunk)) return trunk;
  } catch {
    // Fall through to the error below.
  }
  throw new StackError(`\`gt\` has more than one trunk (${trunks.join(", ")}), and none is the main one. Run \`gt init\`.`);
}

/**
 * The line of branches through `branch`, bottom first, without the trunk.
 * `fork` holds the branches above the point where the line splits.
 */
export function stackOf(graph, branch) {
  if (!graph.parents.has(branch)) {
    throw new StackError(`\`gt\` does not track ${branch}. Run \`gt track\` on it.`);
  }
  const below = [];
  for (let name = branch; name !== graph.trunk; name = graph.parents.get(name)) {
    if (!graph.parents.has(name) || below.includes(name)) {
      throw new StackError(`The stack of ${branch} does not reach ${graph.trunk}. Fix ${name} with \`gt track\`.`);
    }
    below.unshift(name);
  }
  const above = [];
  let next = graph.childrenOf(branch);
  while (next.length === 1) {
    above.push(next[0]);
    next = graph.childrenOf(next[0]);
  }
  return { below, above, fork: next };
}
