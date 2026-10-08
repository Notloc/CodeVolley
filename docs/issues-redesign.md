# Threads → issues redesign — plan

Status: **in progress.** Approved mockup: [issues-mockup.html](issues-mockup.html)
(open it in a browser; it uses sample data and Google Fonts, the real build
must not).

## Why

The UI copies traditional review tools: comment threads pinned to diff lines,
plus an overview feed that shows a few lines of code around each thread. In
practice the snippet rarely shows enough to judge a finding, and threads read
like conversations rather than work items. Turn them into **issues**: an ordered
list where each item has a summary, a detail, a formal resolution, and
comments. Code is viewed in the user's own editor (by link) or in a diff drawer
that slides in from the right, never inline.

## Model

`Thread` becomes `Issue` (src/shared/types.ts, mirrored by hand in
web/src/types.ts):

| Thread | Issue | Notes |
|---|---|---|
| `title` | `summary` | Same meaning, new name. |
| `comments[0].body` | `detail` | Markdown. The comments list now starts with the first real reply. |
| `anchor`, `currentAnchor`, `anchorState` | `locations: Location[]` | `Location = { anchor, currentAnchor, anchorState }`. One finding can point at several places instead of being posted as duplicate threads. |
| `status` | `status` | Unchanged: `open` / `resolved` / `wontfix`. |
| *(none)* | `resolution: Resolution \| null` | `{ status: "resolved" \| "wontfix", body, author, revision, at }`. Non-null exactly when `status !== "open"`. |
| *(none)* | `author`, `createdAt` | Who filed the issue and when, taken from the first comment. |
| `suggestion`, `severity`, `comments`, `awaitingClaude`, `claudeThinking` | unchanged | |
| *(none)* | `priority: number \| null` | Claude-set order; lower comes first. Null for issues created before this field existed. |

Reopening sets `resolution` to null. The event log keeps the old resolution, so
nothing is lost.

## Storage migration

Today there is no schema version: `readReview` (src/daemon/persistence.ts:62)
runs `StoredReviewSchema.parse`, and older files load only because zod fills in
defaults. That can't express renames or restructuring.

- Add `schemaVersion` to `StoredReview`. A missing version means 1; the new
  shape is 2.
- In `readReview`, run `migrate(raw)` before parsing. It steps the file up one
  version at a time, so later migrations slot in the same way.
- Migrating v1 to v2, for each thread:
  - `summary` comes from `title`.
  - `detail` comes from the first comment, which is then removed from
    `comments`.
  - `locations` gets one entry built from `anchor`, `currentAnchor` and
    `anchorState`.
  - For a closed thread, `resolution` is built from its latest
    `thread_status_changed` event (author and time). The note is the last
    comment posted before that event, or "Closed before resolutions were
    recorded." if there isn't one. `revision` is the latest revision at that
    point.
  - Event types are renamed (`thread_created` → `issue_created`,
    `thread_status_changed` → `issue_resolved` or `issue_reopened`, and so
    on). Payloads get the `thread` key renamed to `issue` and `title` to
    `summary`, so old and new events read the same.
- Files are rewritten in the new shape on their next write, not all at once,
  so a downgrade still works on reviews nobody has touched.

## Daemon (src/daemon)

- **reviews-service.ts**
  - `createThread` becomes `createIssue`. It runs the existing per-location
    checks (path in the latest revision, not binary, lines in range) for each
    location.
  - `setStatus` splits into `resolveIssue(actor, id, status, body)`, where the
    note is required, and `reopenIssue`. The `awaitingClaude` and
    `claudeThinking` handling stays as it is today.
  - `reply` loses its `status` option, so resolving always goes through
    `resolveIssue` and always records a note.
  - `getReview` with a `path` filter matches an issue if any of its locations
    is on that path.
  - New: `editResolution`, which lets the user correct Claude's note.
- **Re-anchoring**: in `submitRevision`, the loop runs over each location
  instead of each thread, and every location keeps its own `anchorState`. An
  issue counts as outdated (and joins the `outdated` work queue) only when all
  of its locations are outdated. `findAnchorLine` doesn't change.
- **server.ts**
  - Rename the routes: `/threads/:t` becomes `/issues/:i`, plus
    `/issues/:i/resolve`, `/issues/:i/reopen` and `/issues/:i/resolution`.
  - Both actor prefixes keep sharing one registration, as they do now.
- **Diff drawer**: needs no new endpoint. The existing file-content route plus
  `buildUnifiedRows` already give everything the drawer shows.

## MCP tools (src/adapter, src/shared/internal-api.ts)

| Old | New |
|---|---|
| `create_thread {path, line, end_line, side, title, body, …}` | `create_issue {summary, detail, severity, locations: [{path, line, end_line?, side?}], suggestion?}` |
| `reply {thread, body, status?}` | `comment {issue, body}` |
| `set_status {thread, status}` | `resolve_issue {issue, status: resolved\|wontfix, resolution}` and `reopen_issue {issue}` |
| `focus_thread`, `acknowledge_thread` | `focus_issue`, `acknowledge_issue` |
| *(none)* | `order_issues {issues: [ids]}`: listed issues get priorities 1..n, the rest follow in their existing order |
| `get_review {status?, path?}` | unchanged; the path filter matches any location |

`submit_revision`'s `outdated` result lists issues, with the outdated locations
marked.

## Web UI (web/src)

**New components**

| Component | What it does |
|---|---|
| `IssueList` | The ordered list; keyboard navigation (`j`/`k`, `enter`, `o`, `d`, `esc`). |
| `IssueRow` | The collapsed row: numbered ball, summary, severity, location chips, "needs you" pill, resolution preview. |
| `IssueBody` | The expanded issue: Detail, Resolution and Comments. |
| `ResolutionPanel` | Shows the note, or the Resolve / Won't fix form with the note box, plus Ask Claude to fix it and Reopen. |
| `LocationChip` | Link that opens the file in the editor, plus the Diff button. |
| `DiffDrawer` | Slides in from the right; switches between Hunk and Whole file; tabs between an issue's locations. |
| `ProgressStrip` | One ball per issue; click to jump. |
| `IssueFilters` | Open / Needs you / Closed / All, plus type chips. |

**Removed**: `OverviewTab`, `ThreadPanel`, `ThreadComposer`,
`OutdatedThreadsModal`, and the inline thread rendering in `DiffFile`. The
Details tab stays as a plain diff. An outdated location now shows as a struck-through
chip inside its issue.

**Editor links**
- The absolute path is `review.checkout` plus the location's path. Older
  reviews that have no `checkout` fall back to the repository root from
  `/api/config`.
- Editor choice (VS Code, Cursor, JetBrains, the default app, or a custom URL
  template) is kept in `localStorage`.
- Links use `currentAnchor.line`. If the review was captured from a commit
  rather than the working tree, the file on disk may have moved on since; the
  link's tooltip says so.

**Look**
- Rewrite web/src/index.css around the mockup's colour settings. Dark is the
  default; a light theme is available behind a toggle.
- **Self-host** Bricolage Grotesque and JetBrains Mono as woff2 files under
  `web/public/`, the same way Fredoka is today. CodeVolley promises nothing
  leaves the machine, so no Google Fonts.

**Wording** stays plain: Open, Needs you, Closed, Waiting on Claude, Claude is
working.

**Other changes**
- `Markdown.tsx` keeps linking `t-N` references, so existing review text still
  works, and also links `#N`.
- Review notes (`post_note`), which used to appear in the overview feed, move
  to a slim section above the issue list.

## Reviewer skill and docs

- **claude_skill/interactive-review/SKILL.md**
  - "One finding, one thread" becomes "one finding, one issue". Use several
    locations rather than near-duplicate issues.
  - `summary` is the short imperative line; `detail` explains what is wrong,
    why it matters, and the fix.
  - Resolving always uses `resolve_issue` with a note that says what changed
    and in which revision, or why it won't be fixed. The note should read on
    its own, without the comments.
  - After `submit_revision`, work through the outdated queue with
    `resolve_issue` instead of a reply that sets a status.
- Update INTERACTIVE-REVIEW-MCP.md and README.md to match. Anyone who
  installed the old skill has to reinstall it.

## Order of work

1. **Model and storage.** Shared types, `schemaVersion`, `migrate()`, and
   vitest coverage: a v1 file fixture migrating to v2, covering open, resolved,
   wontfix and outdated threads.
2. **Service and re-anchoring.** Issue methods and per-location re-anchoring,
   with tests for resolve/reopen and the attention flags, plus a reanchor test
   where one location is current and another outdated. (Neither area has tests
   today.)
3. **Routes, internal-api and MCP tools.** Run `npm run typecheck` and
   `npm test`.
4. **Skill and docs.**
5. **Web.** Colour settings, fonts and theme first, then the list, drawer and
   editor links. Delete the old components last. Check with
   `npm run build --prefix web` and by running it against a migrated real
   review.

Steps 1–3 leave the web app unbuildable until step 5, so do this on one
branch.

## Decisions (2026-10-08)

1. **Order and numbering.** Claude sets the order through `priority` (lower
   comes first). Ties fall back to severity, then creation order. Closed issues
   sink below open ones. Each issue's number never changes (`#7`).
2. **Full diff view.** The Details tab stays. It loses the inline thread
   rendering and becomes a plain diff; the file-tree badges link to the
   matching issues.
3. **Filing issues.** A "New issue" button above the list, and clicking a line
   in the diff drawer adds it as a location.
4. **Issue ids.** Keep `t-N` internally. Show and link them as `#N`, and keep
   linking `t-N` in older text.
