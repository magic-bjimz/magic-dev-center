# Magic Dev Center

Local dashboard at http://localhost:4600. Lumber Bunz is the worktree page: every worktree of the repos you point it at, and a way to fell the ones that are done.

A repo path is a seed. Git already knows the worktrees, including ones that live outside the checkout. Add another repo from the page when you want it on the list.

## Setup

Needs `bun`, `git`, and `gh` (logged in, so a merged PR can mark a worktree stale).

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

The server binds to `127.0.0.1` only. POST and DELETE must come from the page's own origin. Chop and fell only touch a path that `git worktree list` currently reports, and never the main checkout. Locked worktrees are left out of fell. A repo whose pull-request lookup fails is not treated as stale.
