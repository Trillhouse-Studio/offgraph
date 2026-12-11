# offgraph

Keep the [Graphite CLI](https://graphite.com/docs/graphite-cli) for your local stacks. Submit and sync them through GitHub, without a Graphite account.

```sh
gt create -am "Add the parser"   # Graphite, as always
gt create -am "Use the parser"
gt submit                        # offgraph: push, open PRs, link them as a GitHub stack
gt sync                          # offgraph: update main, delete merged branches, restack
```

`gt create`, `gt modify`, `gt log` and the other local commands work without a login. `gt submit` and `gt sync` do not. offgraph replaces those two, and uses GitHub's own [stacked pull requests](https://docs.github.com/en/pull-requests/get-started/stacked-prs-quickstart).

offgraph is not affiliated with Graphite or GitHub.

## Install

You need macOS or Linux, and:

- Node 22.13 or newer
- Git 2.40 or newer
- The [Graphite CLI](https://graphite.com/docs/install-the-cli) (tested with 1.8.6)
- The [GitHub CLI](https://cli.github.com), logged in with `gh auth login`
- The GitHub stack extension: `gh extension install github/gh-stack`

```sh
npm install -g github:Trillhouse-Studio/offgraph
offgraph doctor   # check the list above
offgraph enable   # make `gt submit` and `gt sync` use offgraph
```

Then open a new terminal.

`offgraph enable` writes a small `gt` wrapper to `~/.offgraph/bin` and adds that folder to `PATH` in your shell startup file. The wrapper sends `submit`, `sync` and your aliases for them to offgraph, and passes every other command to the real `gt`. Use `--no-modify-shell` to add the `PATH` line yourself. `offgraph disable` undoes it.

You can also skip `enable`, and run `offgraph submit` and `offgraph sync`.

## Submit

`gt submit` pushes the branches from the trunk up to the current one, and opens or updates one pull request for each.

| Option | What it does |
| --- | --- |
| `-s`, `--stack` | Also submit the branches above (`gt ss`) |
| `-d`, `--draft` | Open new pull requests as drafts (default) |
| `-p`, `--publish` | Open new ones as ready, and mark drafts as ready |
| `-u`, `--update-only` | Only update branches that have an open pull request |
| `--restack` | Restack first |
| `-c`, `--confirm` | Show the plan and ask |
| `--dry-run` | Show the plan and stop |
| `-f`, `--force` | Overwrite remote commits that this machine never had |

The title and text of a new pull request come from the first commit of the branch.

## Sync

`gt sync` updates the trunk, deletes merged branches, takes newer versions from GitHub and restacks every local stack.

| Option | What it does |
| --- | --- |
| `-f`, `--force` or `-d`, `--delete-all` | Delete merged branches without a question |
| `--no-restack` | Do not restack |
| `--dry-run` | Show what would change and stop |

It is careful with your work:

- A branch with commits that were never pushed is not deleted or overwritten, also with `--force`.
- A branch that does not restack cleanly stays as it is, and the others continue.
- A branch that another worktree has checked out stays as it is.

## Differences from Graphite

- offgraph has no editor for pull request text, and no support for `--ai`, `--reviewers`, `--merge-when-ready` and some other options. It stops with an error when you use one.
- `gt sync` deletes only merged branches. Graphite also offers to delete branches of closed pull requests.
- `gt sync` stops when your local trunk has commits that GitHub does not have. Graphite overwrites the trunk.
- A GitHub stack is one line. Where a local stack splits, `gt submit --stack` stops at the split.
- `gt get` and other commands that need a Graphite login are unchanged.
- Pull requests from a fork and more than one trunk are not supported.

## How it works

Graphite keeps the parent of each branch in `.git/.graphite_metadata.db`. offgraph reads that file, never writes to it, and uses `git`, `gh` and the local `gt` commands for the rest.

The format of that file is private to Graphite, so a new version of `gt` can break offgraph, and `gt` installed with npm updates itself in the background. The tests run each day with the newest `gt` to find this early. When offgraph cannot read the file, it stops with an error before it changes anything. GitHub's stacked pull requests are also new, and their API can change.

The remote is `origin`. To use another one, run `git config offgraph.remote <name>`.

## Develop

There are no dependencies and no build step.

```sh
npm test
```

The tests use the real `git` and `gt` in temporary repos, with a stand-in for `gh`.

## License

[MIT](LICENSE) © Trillhouse Studio
