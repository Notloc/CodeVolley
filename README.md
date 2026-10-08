# CodeVolley

Local MCP server + web UI for collaborative, issue-based code review between Claude and a developer.

CodeVolley runs entirely on your machine against a local git repository. Claude reviews your changes and files issues — each a summary, a detail, links to the code, and a discussion; you work through them in a web UI — and Claude picks up your comments live. Nothing leaves your machine.

## How it works

CodeVolley is **two processes**, not one:

- **UI daemon** — owns the review store (under `~/.codevolley/`), serves the web UI, and streams live updates. Long-running; you start it manually and leave it up. Binds `http://localhost:4877` by default. One daemon serves a whole repository, linked worktrees included.
- **MCP adapter** — a stdio MCP server that Claude Code launches. It proxies Claude's review tools to the daemon over HTTP. It never starts the daemon itself — if the daemon isn't running, tool calls fail with an error naming the start command.

The daemon owns the repo; the adapter is stateless and talks to the daemon for the checkout it was launched in (see [Ports and worktrees](#ports-and-worktrees)). So pointing the daemon at a different repo is all you need — Claude's tools follow.

The third piece is the **reviewer skill** — and it's core, not garnish. The whole exchange is driven from Claude Code over MCP: the shipped [`interactive-review`](claude_skill/interactive-review) skill is what turns a Claude session into the reviewer (what to look for, how findings become issues, the comment/fix/resolve loop). The web UI is your side of the volley; without the skill installed, Claude has the tools but not the choreography. Install it in [Reviewer skill](#reviewer-skill) below.

## Prerequisites

- **Node.js 18+**
- A **git repository** to review (the daemon requires the target to be a git repo)
- **[Claude Code](https://claude.com/claude-code)** for the reviewer side (to register the MCP adapter)

## Setup

Clone CodeVolley somewhere (it lives outside the repos you review). The web UI is a **separate npm package** with its own dependencies, so install in both places:

```bash
npm install                 # daemon + adapter deps
npm install --prefix web    # web UI deps  (don't skip this)
npm run build               # compiles the daemon/adapter (dist/) and the web UI (web/dist/)
npm link                    # puts the `codevolley` and `codevolley-mcp` commands on your PATH
```

`npm link` symlinks the built binaries globally so you can run `codevolley` from any repo. (Prefer not to link? See [Running without `npm link`](#running-without-npm-link).)

## Running the UI daemon

From **inside the repo you want to review**:

```bash
cd /path/to/your/repo
codevolley serve
```

Then open **http://localhost:4877**.

To review a repo without `cd`-ing into it, pass `--repo`:

```bash
codevolley serve --repo /path/to/your/repo
```

Notes:
- The daemon is long-running and independent of any Claude session — leave it up as long as you want the UI reachable.
- Default port is **4877**; the startup line says which port was chosen and why. Only one daemon can hold a port at a time — see [Ports and worktrees](#ports-and-worktrees) for running several checkouts side by side.
- If the target isn't a git repo, it exits with `codevolley: not a git repository`.

### Ports and worktrees

One daemon serves a whole **repository**: the main checkout and every linked git worktree of it. Start it from any of them (`codevolley serve` in a worktree works too) and all reviews for that repository show up in the same list, each tagged with the checkout it was captured from. Claude sessions running in different worktrees all talk to that one daemon; each review is captured from the worktree its session runs in.

The daemon and adapter pick the port by the same rules, so they agree without any registration step:

1. `CODEVOLLEY_PORT` in the environment, if set.
2. `"port"` in the repository's `.codevolley/config.json` (read from the main checkout), if present.
3. Otherwise **4877**.

Two different repositories can't share a port, so pin one of them with `"port"` if you review both at once.

The adapter works out which repository and checkout it's in from *its* working directory, so it must be launched from inside the checkout it should review. Claude Code does this for you: it starts MCP servers in the session's project directory.

### Running without `npm link`

If you'd rather not link globally, call the built entry point directly and point it at your repo:

```bash
node /absolute/path/to/CodeVolley/dist/daemon/cli.js --repo /path/to/your/repo
```

(`npm run serve` also works, but only from the CodeVolley directory itself — it reviews CodeVolley's own repo, so it's really just for developing CodeVolley.)

## Connecting Claude Code

Register the adapter as an MCP server (it's a stdio server, no repo argument — it finds the daemon for the checkout it's launched in). With the `npm link` from setup, the `codevolley-mcp` command is on your PATH:

```bash
claude mcp add codevolley -- codevolley-mcp
```

- Add `--scope project` to write a `.mcp.json` at the repo root instead of the default local scope. The local scope is keyed by directory, so it won't apply inside worktrees; a `.mcp.json` follows the checkout, so prefer it if you use worktrees (gitignore it if you don't want to share it).
- To force a port for one session, pass it through: `claude mcp add codevolley --env CODEVOLLEY_PORT=4878 -- codevolley-mcp`. Prefer `"port"` in `.codevolley/config.json`, which the daemon honours too.
- Didn't `npm link`? Use the absolute path instead: `claude mcp add codevolley -- node /absolute/path/to/CodeVolley/dist/adapter/index.js`.
- Verify with `claude mcp list` (or `/mcp` in a session). Tools surface as `mcp__CodeVolley__*`.

The daemon must be running for the tools to work; if it's down, a tool call fails with an error naming `codevolley serve`, and starting it unblocks the next call — no session restart needed.

## Reviewer skill

The repo ships the reviewer-side Claude skill at [`claude_skill/interactive-review/`](claude_skill/interactive-review) — it drives the review (what to look for, how findings become issues, the comment/fix/resolve loop) on top of the MCP tools. **Treat this as part of setup, not an optional extra** — the MCP tools alone give Claude the ability to file issues, but the skill is what makes a session behave like a reviewer.

Install it into Claude Code by copying or symlinking that folder into a skills directory — `~/.claude/skills/` (personal) or `<repo>/.claude/skills/` (project):

```bash
ln -s /absolute/path/to/CodeVolley/claude_skill/interactive-review ~/.claude/skills/interactive-review
```

With the skill installed, all three pieces are in place — see [Running a review](#running-a-review).

## Running a review

With all three pieces in place (daemon up, adapter registered, skill installed):

1. Start the daemon in your repo (`codevolley serve`) and keep a browser tab on `http://localhost:4877`.
2. In Claude Code, start the review: `/interactive-review` (optionally `/interactive-review <branch>`, or `/interactive-review diff` for uncommitted changes only) — or just ask Claude to "review this with me". Claude computes a merge-base, creates the review, and starts filing issues; the review list page picks the new review up automatically.
3. Work the issue list in the web UI: read, comment, resolve or mark won't-fix with a short note, or hit **Ask Claude to fix it** to have Claude take the obvious action. Each location opens the file in your editor (VS Code, Cursor or JetBrains — pick in the header), or in a diff drawer next to the list. Post a review-level note to steer ("skip style nits"). Between your actions Claude parks in a wait loop — the UI shows *Claude is listening* — and your replies wake him.
4. After Claude makes fixes, he submits a new revision; issue locations follow the code into it, and Claude closes each fixed issue with a note saying what changed. A location that can no longer be found shows struck through.
5. Everything persists under `~/.codevolley/`, so a later Claude session can resume the same review.

### Keep the Claude Code window in view

The web UI is only **half the loop** — the reviewer is a live Claude Code session in your terminal, and it needs occasional supervision:

- **Tool approvals**: MCP tool calls can sit waiting for permission in the Claude Code window. Until you approve, nothing moves — the web UI just shows issues waiting.
- **Idle timeouts**: after a long enough quiet stretch, Claude Code ends its wait — the session disconnects and stops picking up your replies. If issues sit at *Waiting on Claude* longer than expected, check the terminal and nudge the session ("continue the review") or re-run `/interactive-review` to resume.

In short: review with the browser and the terminal both visible. The UI's presence line (*Claude is listening / working*) is a hint, not a guarantee — the terminal is the source of truth.

## Data & persistence

Reviews are stored as JSON outside the repository, under **`~/.codevolley/<repo path>/`** — the repository's main-checkout path with its separators flattened, the same layout Claude Code uses for `~/.claude/projects/`. For example, reviews for `/home/dev/Work/repo` live in `~/.codevolley/-home-dev-Work-repo/reviews/`. One store covers the main checkout and all of its worktrees; each review records which checkout it was captured from. Set `CODEVOLLEY_HOME` to move the whole tree elsewhere.

Reviews created by older versions in `<checkout>/.codevolley/reviews/` are moved into the store the first time a daemon runs against that repository (the startup log says how many). The only thing that stays in the repository is the optional `.codevolley/config.json` described next.

## Customizing the file tree (optional)

By default the file tree lists every changed file flat. You can group it into named sections per repository by adding **`.codevolley/config.json`** at the root of the main checkout of the repo you review:

```json
{
  "sections": [
    { "name": "Database", "pattern": "src/db/",    "priority": 1 },
    { "name": "Java",     "pattern": "src/com/",    "priority": 2 },
    { "name": "Vue",      "pattern": "**/*.vue",    "priority": 3 },
    { "name": "Tests",    "pattern": "**/*.test.*", "priority": 4 }
  ]
}
```

- **`priority`** orders sections ascending — `1` shows first. Each file lands in the first section it matches; anything unmatched falls into a trailing **Other** group. The file tree and the diff stack both follow this grouping/order.
- **`pattern`** with no wildcard is a directory/exact prefix (`src/db/` matches `src/db/foo.ts`, not `src/database.ts`). With wildcards it's a glob: `*` stays within a path segment, `**` spans separators (`**/*.vue`, `src/db/**`).
- Does nothing until configured. It's fetched once when the UI loads, so **refresh the page** after editing. Gitignore `.codevolley/` to keep it per-developer, or commit the file to share it with the team.
- The same file can pin the daemon port for this repository with `"port": 4878` — see [Ports and worktrees](#ports-and-worktrees).

Once sections are configured, each header in the file tree can be **collapsed** (click the header) and **soloed** (click the eye icon to filter the tree and diff view down to just that section; click again to clear).

## Development

```bash
npm run dev:daemon    # daemon with reload (tsx watch)
npm run typecheck     # type-check the daemon/adapter
npm test              # vitest
```

The daemon serves the **built** web assets from `web/dist/`, so after changing the frontend, re-run `npm run build:web` (or run Vite separately in `web/` for HMR).

## Scripts

| Script | What it does |
| --- | --- |
| `npm run build` | Compile daemon/adapter (`dist/`) + build web UI (`web/dist/`) |
| `npm run build:web` | Build just the web UI |
| `npm run serve` | Start the daemon against CodeVolley's *own* repo (dev only — use `codevolley serve` from your target repo instead) |
| `npm run dev:daemon` | Daemon with file-watch reload |
| `npm run dev:adapter` | Run the MCP adapter from source |
| `npm run typecheck` | Type-check without emitting |
| `npm test` | Run the test suite |

## Further reading

- [`INTERACTIVE-REVIEW-MCP.md`](INTERACTIVE-REVIEW-MCP.md) — the full design doc (architecture, tool contracts, re-anchoring semantics).
- [`docs/split-view.md`](docs/split-view.md) — notes on the deferred side-by-side diff view.
