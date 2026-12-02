# Magic Dev Center

A local dashboard at http://localhost:4600. It is a home for small tools that sit next to the work. Lumber Bunz is the only one so far. More will show up here as they earn a place.

## Lumber Bunz

Lumber Bunz watches the worktrees of the repos you point it at and chops the ones that are done.

A repo path is a seed. Git already knows every worktree of that repo, including ones that live outside the checkout. Add another repo from the page when you want it on the list. Each row shows the path, size, last commit, uncommitted changes, and the matching pull request. Chop removes one worktree and its local branch. Auto-Chop takes the clean ones whose pull request merged or closed, and the ones whose directory is already gone. Dirty and locked worktrees stay.

![Lumber Bunz, the worktree list](screenshots/screenshot-lumber-bunz.png)

## Setup

Needs `bun`, `git`, and `gh` (logged in, so a merged pull request can mark a worktree ready to chop).

```bash
cp .env.example .env   # optional: MDC_REPO seeds the first launch
./scripts/agent.sh install
```

The launchd agent starts the server at login and restarts it if it dies. `MDC_REPO` is read only while `data/repos.json` is missing. After that, the page owns the list.

| Command | Does |
|---|---|
| `./scripts/agent.sh restart` | Pick up code or `.env` changes |
| `./scripts/agent.sh status` | Running state and pid |
| `./scripts/agent.sh logs` | Tail `~/Library/Logs/magic-dev-center.log` |
| `./scripts/agent.sh uninstall` | Stop and remove the agent |

## Safety

The server binds to `127.0.0.1` only. POST and DELETE must come from the page's own origin. Chop and Auto-Chop only touch a path that `git worktree list` currently reports, and never the main checkout. Locked worktrees are left out of Auto-Chop. A repo whose pull-request lookup fails is not treated as ready to chop.
