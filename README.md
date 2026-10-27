# MagicDev Center

Local dashboard at http://localhost:4600 for one repo:

- PRs I opened or was asked to review, plus pinned PRs (pins live in localStorage).
- Worktrees with size, uncommitted changes and PR state. Deep remove (worktree + local branch) and auto-prune (PR merged/closed or directory missing, clean only).
- My open Linear tickets.
- Dev service ports (app, admin, spellbook, Supabase).
- Buttons that open Claude Desktop with a prompt via `claude://code/new?q=<prompt>&folder=<path>`.

## Setup

Needs `bun`, `git`, and `gh` (logged in).

```bash
cp .env.example .env   # set MDC_REPO and LINEAR_API_KEY
./scripts/agent.sh install
```

The launchd agent starts the server at login and restarts it if it dies.

| Command | Does |
|---|---|
| `./scripts/agent.sh restart` | Pick up code or `.env` changes |
| `./scripts/agent.sh status` | Running state and pid |
| `./scripts/agent.sh logs` | Tail `~/Library/Logs/magic-dev-center.log` |
| `./scripts/agent.sh uninstall` | Stop and remove the agent |

In a Claude session opened in this folder, `preview_start` with `magic-dev-center` attaches the browser pane to the running server.

## Safety

The server binds to `127.0.0.1` only. POST requests must come from the page's own origin. Remove and prune only touch paths in `git worktree list`, never the main checkout.
