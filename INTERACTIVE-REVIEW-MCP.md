# Interactive Code Review — MCP Contract

**Status:** Draft for implementation · **Author:** Claude + Colton · **Date:** 2026-07-07
**Name:** `CodeVolley` (MCP server name `CodeVolley`, so tools surface as `mcp__CodeVolley__*`)

A local MCP server + web UI for collaborative, issue-based code review between Claude and a developer. Claude submits a diff and streams issues as it reviews — each a summary, a detail, the code locations it concerns, a discussion, and eventually a written resolution; the developer reads, comments, resolves, and files issues of their own in the browser. Claude picks up UI activity through a long-polling wait tool, so the loop feels live without chat nudges.

Built in the mold of CodeCanon: a repo-local server launched via stdio MCP, an embedded HTTP server for the UI, JSON persistence in a dot-directory at the repo root.

---

## 1. Concepts

| Concept | Summary |
|---|---|
| **Review** | The unit of work. Owns revisions, issues, notes, and an event log. Resolved by id or title. Status `open` or `closed`. |
| **Revision** | An immutable snapshot of the diff under review (Gerrit "patchset" model). Numbered 1..n. Submitting a new revision never mutates an old one. |
| **Issue** | One finding: a one-line summary, a markdown detail, one or more locations (lines or ranges of files in a revision), a severity, a status, a discussion, and — once closed — a resolution. Issues are listed in a Claude-set priority order. (Issues replaced line-anchored comment threads in schema v2 — see [docs/issues-redesign.md](docs/issues-redesign.md).) |
| **Resolution** | How an issue was closed: `resolved` or `wontfix`, a note saying what was done or why not, who closed it, and in which revision. |
| **Comment** | One message in an issue's discussion. Author is `claude` or `user`. Body is markdown. |
| **Note** | A review-level message not anchored to any line — progress ticker entries, the final summary, or user directives ("skip the style stuff"). |
| **Event** | An append-only log entry with a monotonically increasing `seq`. The `wait_for_activity` cursor runs over this log. |

### Identity and persistence

- Reviews get short slug ids (server-generated). Tools accept id **or** title, CodeCanon-style. Titles aren't unique (each round of reviewing a branch gets a new review), so a title resolves to the newest review that isn't closed, else the newest closed one.
- Persist everything as JSON under **`.codevolley/`** at the repo root (mirror `.codecanon/`; document that it should be gitignored).
- The server is git-aware: it runs `git` in the repo root to capture revisions. This is what makes side-by-side rendering and re-anchoring possible without Claude shipping file contents through tool calls.

### Two processes, not one

CodeVolley splits into two independently-running pieces rather than one process wearing both hats:

- **UI daemon** — owns `.codevolley/`, the embedded HTTP UI, and the SSE event stream. Long-running and independent of any Claude Code session. **Started manually** by the developer (e.g. `codevolley serve` from the repo root) and left running for as long as they want the UI reachable. Nothing auto-launches it — if you want to just browse a review, you don't need Claude Code open at all, as long as you started the daemon yourself.
- **MCP adapter** — the thin stdio process Claude Code spawns per session, one process per session per repo (stdio has no cross-session sharing, so one adapter can never serve two repos). It holds no state of its own: every tool call is proxied to the UI daemon's internal HTTP API (e.g. `POST /internal/reviews/:id/issues`, `GET /internal/events?after=42` for `wait_for_activity`'s long poll) and the response translated back into an MCP tool result.

The adapter never spawns the daemon. If a tool call comes in and the daemon isn't reachable on its port, the call fails with a structured error (§6) naming the exact start command — Claude surfaces that to the user and retries once it's running. This check happens on every call, not just once at adapter startup, so starting the daemon mid-session unblocks the very next tool call with no session restart needed.

- The daemon binds a fixed default port — **4877**, chosen deliberately off the beaten path to avoid the usual local-dev squatters (3000, 5173, 8000, 8080, 5000, 4200, …). If it's already taken by something else, it fails to start with a clear error rather than silently picking a different one.
- The `.mcp.json` entry for the adapter must set an explicit `timeout` (ms). Claude Code's built-in per-call default is generous, but it's overridable globally via `MCP_TOOL_TIMEOUT`, and `wait_for_activity`'s long poll (§3) must never get clipped by it. Recommend `"timeout": 120000` — comfortably above the 100s long-poll cap.

---

## 2. Data model

Shapes below are the tool-facing JSON contract. Internal storage is the implementer's choice.

### Review

```jsonc
{
  "id": "rv-a3f8",
  "title": "ticket-27514 MSAPR module review",
  "status": "open",              // open | complete | reopened | closed
  "createdAt": "…",
  "url": "http://localhost:4877/review/rv-a3f8",
  "revisions": [ /* Revision, ascending */ ],
  "issues":    [ /* Issue */ ],
  "notes":     [ /* Note */ ],
  "lastSeq": 42                   // highest event seq — hand to wait_for_activity
}
```

### Revision

```jsonc
{
  "number": 2,
  "message": "Fixes for t-4, t-7",
  "base": "8f21c0d",             // resolved SHA
  "head": "WORKTREE",            // resolved SHA, or the literal "WORKTREE"
  "paths": [":!vue/", ":!war/WEB-INF/jsp/", ":!war/WEB-INF/tags/"],
  "capturedAt": "…",
  "files": [
    { "path": "src/com/…/Foo.java", "status": "modified" }
    // status: added | modified | deleted | renamed | binary
    // renamed carries oldPath. binary files (detected via git) skip full-content
    // capture entirely — no diff, no issue locations, just presence.
  ]
}
```

**Capture semantics.** The server runs `git diff <base> <head> -- <paths>` (worktree head = `git diff <base> -- <paths>`, which includes uncommitted changes) and stores, per changed file, the **full old and new content** plus computed hunks. Full content is required for side-by-side rendering and re-anchoring; hunk-only storage is insufficient. `base` is any committish — Claude computes merge-bases itself and passes the result; the server does not do merge-base logic.

**Worktree heads are snapshots.** When head is `WORKTREE`, content is captured at submit time. Later edits to the working tree do not change the revision — that's what `submit_revision` is for.

### Issue

```jsonc
{
  "id": "t-4",                   // shown as #4; the "t-" prefix predates issues
  "severity": "issue",           // issue | suggestion | question | nit
  "status": "resolved",          // open | resolved | wontfix
  "summary": "Enum passed as toString()",
  "detail": "…markdown: what's wrong, why it matters, the fix…",
  "author": "claude",            // who filed it
  "createdAt": "…",
  "priority": 2,                 // display rank, lower first; null = unranked (after ranked, creation order)
  "locations": [
    {
      "anchor": {                 // where it was filed, never mutated
        "revision": 1,
        "path": "src/com/…/FooRepo.java",
        "side": "NEW",           // NEW | OLD
        "line": 118,
        "endLine": null           // optional range end (inclusive)
      },
      "currentAnchor": { "revision": 2, "line": 121, "…": "…" },
      "anchorState": "current"   // current | outdated
    }
  ],
  "suggestion": "repo.getMany(scope, query, status);",  // optional replacement code for the first location's range
  "resolution": {                 // null while open; cleared on reopen
    "status": "resolved",        // resolved | wontfix
    "body": "Passes the enum through; FooRepo.getMany now takes Status.",
    "author": "claude",
    "revision": 2,
    "at": "…"
  },
  "comments": [
    { "id": "c-1", "author": "user", "body": "…markdown…", "createdAt": "…" }
  ],
  "awaitingClaude": false,       // user input Claude hasn't handled
  "claudeThinking": false        // Claude has focused this issue
}
```

Severity guide (aligns with the existing review skill's vocabulary): `issue` = should fix before merge; `suggestion` = consider / non-blocking improvement; `question` = reviewer needs information; `nit` = trivia, take or leave. The UI should style these distinctly and let the user filter by them.

Locations may point at **any line of any file present in the revision** (either side), not just changed lines — full content is stored, and reviewers legitimately comment on unchanged context. Anchoring to a file not in the revision is an error (see §6).

**Anchoring is independent of diff rendering.** An anchor is a position in the revision's base or head file content — never a position in a particular diff view. This is what allows the UI to offer view lenses (per-commit narrowing, §5) without invalidating locations: however the diff is sliced for display, every location still lands on its line.

### Note

```jsonc
{ "id": "n-2", "author": "claude", "kind": "progress", "body": "Pass 1: repo layer — 3/9 files", "createdAt": "…" }
// kind: progress | summary | note
```

`progress` notes power the live status line in the UI (only the latest matters visually; keep history). `summary` is rendered prominently (opening plan, closing summary). `note` is everything else, including user-authored directives from the UI.

### Event

```jsonc
{ "seq": 43, "createdAt": "…", "actor": "user", "type": "comment_added", "payload": { /* see §4 */ } }
```

Types: `issue_created`, `comment_added`, `comment_edited`, `issue_resolved`, `issue_reopened`, `resolution_edited`, `issues_ordered`, `issue_attention_cleared`, `issue_focused`, `note_added`, `revision_submitted`, `user_done`, `review_completed`, `review_marked_reopened`, `review_closed`, `review_reopened`. Every state change appends an event, whichever side caused it.

---

## 3. MCP tools

Fifteen tools. All take `review` (id or title) except `create_review`. Errors are structured (§6).

### `create_review`

Create a review **and capture revision 1** in one call.

```jsonc
// params
{
  "title": "ticket-27514 MSAPR module review",
  "base": "8f21c0d",             // required committish (pass a merge-base SHA for branch reviews)
  "head": "WORKTREE",            // optional committish, default "WORKTREE"
  "paths": [":!vue/"]            // optional git pathspecs
}
// result
{ "id": "rv-a3f8", "url": "…", "revision": 1, "files": [ …RevisionFileSummary ], "lastSeq": 1 }
```

The server should open (or offer) the URL; at minimum the tool result carries it so Claude can hand it to the user.

### `submit_revision`

Capture a new immutable revision and re-anchor every issue's locations.

```jsonc
// params — base/head/paths default to the previous revision's values (WORKTREE is re-captured)
{ "review": "rv-a3f8", "message": "Fixes for t-4, t-7", "base": "…?", "head": "…?", "paths": ["…?"] }
// result
{
  "revision": 2,
  "files": [ … ],
  "reanchored": [ { "issue": "t-2", "path": "src/…/Foo.java", "line": 121 } ],  // one entry per location found
  "outdated":   [ "t-4", "t-7" ]   // every location lost on this submission — Claude should re-inspect these
}
```

Submitting to a `complete`, `reopened` or `closed` review reopens it (logged as an event). For a `reopened` review this shouldn't normally happen: the follow-up work gets a new review.

**Re-anchoring (behavioral contract, implementation free):** for every location of every issue — including locations already `outdated`, retried from the last revision they were found in — locate the line in the new revision by exact line-content match with surrounding-context corroboration (git-apply-style fuzz is the right mental model). Unambiguous match → update `currentAnchor`, `anchorState: current`. No match or ambiguous → `anchorState: outdated`; the location keeps its last good `currentAnchor`. An issue appears in `outdated` only when this submission leaves **all** of its locations outdated — an issue still found somewhere hasn't been dealt with. After a fix pass, that list tells Claude which issues to re-verify and resolve.

### `create_issue`

```jsonc
// params
{
  "review": "rv-a3f8",
  "severity": "issue",
  "summary": "Enum passed as toString()",
  "detail": "…markdown, may include code blocks…",
  "locations": [
    { "path": "src/com/…/FooRepo.java", "line": 118, "end_line": null, "side": "NEW" }  // end_line, side optional
  ],
  "suggestion": null,             // optional replacement code for the first location's range
  "priority": null                // optional; usually set afterwards with order_issues
}
// result
{ "issue": "t-4" }
```

Locations point into the **latest revision**; every one is validated, and one bad location rejects the whole issue. One finding is one issue — the same problem in several places is one issue with several locations.

### `comment`

```jsonc
// params
{ "review": "rv-a3f8", "issue": "t-4", "body": "…" }
// result
{ "issue": "t-4", "comment": "c-2" }
```

Comments never change status — closing goes through `resolve_issue`, so every closed issue carries a note.

### `edit_comment`

Edit a comment's body. Only the comment's own author may edit it — an MCP tool call is always actor `claude`, so this can only target Claude's own comments; the UI offers the equivalent for the user's own comments directly (not through this tool). Editing truncates the discussion: every comment after the edited one is discarded, since later replies may have been responding to the old text — the same reasoning behind message-edit truncation in a chat transcript.

```jsonc
// params
{ "review": "rv-a3f8", "issue": "t-4", "comment": "c-2", "body": "…new markdown…" }
// result
{ "issue": "t-4", "comments": [ /* the issue's comments, post-truncation */ ] }
```

### `resolve_issue`

Close an issue with a resolution note. The note is shown in place of the discussion, so it should stand alone. Resolving a closed issue replaces its resolution.

```jsonc
// params
{ "review": "rv-a3f8", "issue": "t-4", "status": "resolved", "resolution": "…what changed, or why not…" }  // resolved | wontfix
// result
{ "issue": "t-4", "resolution": { /* Resolution */ } }
```

### `reopen_issue`

```jsonc
// params
{ "review": "rv-a3f8", "issue": "t-4" }   // clears the resolution; the event log keeps it
```

### `order_issues`

Rank issues for display. Listed issues get priorities 1..n in order; the rest follow in their existing order.

```jsonc
// params
{ "review": "rv-a3f8", "issues": ["t-7", "t-2", "t-4"] }
// result
{ "order": ["t-7", "t-2", "t-4", "t-1", "…"] }
```

### `focus_issue` / `acknowledge_issue`

```jsonc
// params (both)
{ "review": "rv-a3f8", "issue": "t-4" }
```

`focus_issue` marks the issue Claude is working on (one at a time); `acknowledge_issue` clears `awaitingClaude` without a comment.

The UI additionally edits resolution notes (`PUT …/issues/:id/resolution`); there's no tool for it, since Claude can re-resolve.

### `post_note`

```jsonc
// params
{ "review": "rv-a3f8", "kind": "progress", "body": "Pass 2: semantics review running" }
```

### `wait_for_activity`

The liveness primitive. Long-polls the event log for **user-actor events** past a cursor.

```jsonc
// params
{ "review": "rv-a3f8", "after": 42, "timeout_seconds": 90 }
// result — immediately if events already exist past `after`, else when one arrives, else at timeout
{ "events": [ { "seq": 43, "actor": "user", "type": "comment_added", "payload": { … } } ], "lastSeq": 43, "timedOut": false }
```

- Filters to `actor: user` — Claude knows its own actions and shouldn't be echoed. (`user_done` and user-side `review_closed` are user-actor and thus included.)
- Default timeout 90s; **cap at 100s** and document why: it must return before the MCP client's tool timeout kills the call. On timeout: `{ "events": [], "lastSeq": <unchanged>, "timedOut": true }` — Claude just calls again. The empty-timeout → re-call loop is the idle state of an interactive session.
- While a `wait_for_activity` call is open, the server knows Claude is parked: surface this in the UI (see §5, presence).

### `get_review`

Full state snapshot — the resume/recovery tool. A fresh Claude session reconstructs the entire review from one call.

```jsonc
// params
{ "review": "rv-a3f8", "status": ["open"], "path": null }   // optional issue filters (path matches any location); default: everything
// result: the Review shape from §2, issues filtered as requested, always with lastSeq
```

### `close_review`

```jsonc
// params
{ "review": "rv-a3f8", "summary": "…optional markdown closing summary…" }
```

Sets status `closed`, posting the summary (when given) as a `summary` note. The summary is optional — the outcome usually already lives in the PR or ticket. The user can also close from the UI, including straight from the overview with no message (event `review_closed`, actor `user`, `summary: null`).

While a review is `closed`, every issue tool and `post_note` are rejected (§6) — the caller must `reopen_review` first. `submit_revision` remains the sole exception: submitting new work is itself an unambiguous signal to reopen, so it does so implicitly (§3, `submit_revision`).

### `complete_review`

```jsonc
// params
{ "review": "rv-a3f8" }
```

Sets status `complete`: reviewing is done and the changes are ready to land on the real branch. The review lifecycle is **open → complete → closed**: whoever lands the changes (usually the session that ran the review, or an agent coordinating several) stages them from the review's checkout onto the real branch, then calls `close_review`. A complete review stays writable — comments and notes still work — and `submit_revision` reopens it. The user can mark a review complete from the review page or the overview (event `review_completed`, actor `user`). Completing a closed review is rejected; reopen it first.

### `list_reviews`

```jsonc
// params
{ "status": ["complete"] }   // optional; default ["open", "complete", "reopened"]
```

Every review in the repository (across all its worktrees), newest first, each with its `checkout` path and a stats summary (issue counts, `completedAt` — when it was marked complete or reopened — and `closedAt`). An agent coordinating several reviews uses it to find `complete` ones waiting to land and `reopened` ones waiting to be closed out.

### `mark_reopened`

```jsonc
// params
{ "review": "rv-a3f8" }
```

The alternative to `complete_review`. Sets status `reopened`: reviewing is done, but the change isn't approved; it needs more work, and once that's done a new review takes over. The lifecycle is **open → reopened → closed**: the status tells whoever closes the review out which close-out to do — fixes made during the review are still staged on the real branch as for a complete review, and they also make sure the open issues record what needs to change, then call `close_review`, usually with a summary of what's outstanding. A reopened review stays writable. The user can mark a review reopened from the review page or the overview (event `review_marked_reopened`, actor `user`). Marking a closed review reopened is rejected; reopen it first. Not to be confused with `reopen_review`, which returns a review to `open`.

### `reopen_review`

Explicitly return a complete, reopened or closed review to open without submitting a new revision.

```jsonc
// params
{ "review": "rv-a3f8" }
```

---

## 4. Event payloads

Payloads carry enough context that Claude can usually act **without** a follow-up `get_review`:

| Type | Payload |
|---|---|
| `issue_created` | The full Issue object. |
| `comment_added` | `{ "issue": <full Issue including all comments>, "comment": <the new Comment> }` — full issue included because replying well requires the discussion. |
| `comment_edited` | `{ "issue": <full Issue, post-truncation>, "comment": <the edited Comment>, "truncated": [<comment ids removed>] }` |
| `issue_resolved` | `{ "issue": "t-4", "summary": "…", "status": "wontfix", "resolution": <Resolution> }` |
| `issue_reopened` | `{ "issue": "t-4", "summary": "…" }` |
| `resolution_edited` | `{ "issue": "t-4", "summary": "…", "resolution": <Resolution> }` |
| `issues_ordered` | `{ "order": ["t-7", "t-2", …] }` |
| `issue_focused` / `issue_attention_cleared` | `{ "issue": "t-4", "summary": "…" }` (focus adds `unfocused`). |
| `note_added` | The Note. User-authored notes are directives — Claude should treat them as steering input. |
| `revision_submitted` | `{ "revision": 2 }` (Claude-actor only; excluded from the user-filtered stream). |
| `user_done` | `{}` — the user clicked "Done for now". Signals Claude to exit the wait loop and wrap up (address anything outstanding, summarize in chat). The review stays open; it closes once it is complete and landed. |
| `review_completed` | `{}` — the review is done and its changes are ready to land: stage them onto the real branch, then `close_review`. |
| `review_marked_reopened` | `{}` — reviewing is done but the change isn't approved: stage any fixes made during the review as for a complete one; make sure the open issues record what needs to change, then `close_review` with a summary of what's outstanding. |
| `review_closed` | `{ "summary": "…" \| null }` |
| `review_reopened` | `{}` — emitted both by explicit `reopen_review` and by `submit_revision`'s implicit reopen of a complete, reopened or closed review (alongside `revision_submitted`). |

---

## 5. Web UI contract

What it must let the user **do** (design freedom on everything else):

- **Diff viewing** — per-file side-by-side (unified as a toggle), file tree with per-file open-issue counts, revision switcher, old↔new revision comparison for a file. (Since the issues redesign, issues no longer render inline in the diff — see the issue list below.)
- **View lenses** — narrow the displayed diff to a commit sub-range within the revision (e.g. just the latest commit, or commit-by-commit), computed on demand via git; no new revision and no Claude involvement. Because anchors live in revision content, not in a diff rendering (§2), locations survive lens changes. Filing issues inside a lens is allowed when the target line's content exists identically at the revision head (or base, for OLD-side) — the same matcher re-anchoring uses; otherwise the UI explains the line was superseded and offers the full view. Lenses are unavailable when the sub-range isn't expressible in git history (e.g. a squashed range); degrade to the full view.
- **Issue list** — issues in priority order, each with its summary, detail, locations (links that open the file in the user's editor, plus a diff drawer), resolution and discussion. File an issue; comment; edit your own comment (truncates later ones, mirroring `edit_comment`, §3); resolve or mark won't-fix with a note, edit a note, reopen; filter by status and severity. A `suggestion` renders as a proposed-change block.
- **Review-level actions** — write a note (directive to Claude); **"Done for now"** button emitting `user_done`; close review.
- **Liveness** — the UI updates live (SSE or websocket) as Claude streams issues and notes in; no manual refresh.
- **Presence** — a status line showing the latest `progress` note, plus an indicator derived from server state: "Claude is listening" while a `wait_for_activity` call is open, "Claude is working" otherwise (while the review is open). This is what makes the collaboration feel two-way.
- **Multiple reviews** — a picker across the persisted reviews in `.codevolley/`.

Server: embedded HTTP on localhost, fixed default port (e.g. 4877), configurable. No auth (localhost, single developer).

---

## 6. Errors

Structured, self-correcting error strings (the caller is a model — errors should teach):

- Unknown review/issue id → include the list of valid ids (+titles for reviews).
- `create_issue` with a location on a path not in the latest revision → say so and include the revision's valid paths.
- `create_issue` with a location on a `binary`-status file → say so; binary files have no line content to anchor to.
- Line out of range → include the file's line count on that side.
- Invalid committish in `create_review`/`submit_revision` → surface git's stderr.
- `wait_for_activity` with `after` > `lastSeq` → error (cursor from the future indicates a bug), include current `lastSeq`.
- Any issue tool or `post_note` on a `closed` review → error naming the review and pointing at `reopen_review`.
- `edit_comment` on a comment not authored by the caller → error naming the actual author.
- Any tool call when the UI daemon isn't reachable → error naming the start command (`codevolley serve`); Claude should tell the user and retry the call once it's running — no session restart needed.

---

## 7. The workflow this contract serves

For the implementer's intuition — the companion skill drives this sequence:

1. **Open.** (Assumes the user has already started the UI daemon — `codevolley serve` — for this repo; if not, `create_review` fails with the daemon-not-running error and Claude asks them to start it.) Claude computes the merge-base, calls `create_review` (excluding frontend paths), hands the user the URL, posts a `progress` note with the review plan.
2. **Stream.** Claude reviews file-by-file (existing two-pass methodology). Each verified finding becomes `create_issue` immediately; at the end Claude ranks them with `order_issues` — the user reads and replies while Claude is still reviewing.
3. **Converse.** Claude interleaves reviewing with draining `wait_for_activity`; after the final pass it parks in the wait loop. User comments get answered; user-filed issues get investigated and answered; user notes steer the remaining review.
4. **Fix.** The user asks Claude to fix an issue → Claude edits the code → `submit_revision` → the result's `outdated` list tells Claude which issues to re-verify → verified fixes get `resolve_issue` with a note saying what changed. This loop — fix, resubmit, re-anchor, resolve — is the core payoff of the revision model.
5. **Close.** On `user_done` (or the user saying so in chat): resolve loose ends, `close_review` (summary optional). State persists in `.codevolley/`; a later session resumes via `get_review`.

## 8. Explicitly out of scope (v1)

- Issues on files outside the diff (whole-repo commentary).
- Multi-user / remote access, auth.
- Git write operations (the server only reads; Claude edits code through its own tools).
- Applying `suggestion` blocks from the UI (render-only in v1).
- Cross-review linking, dashboards, metrics.
- Re-anchoring across a changed `base` between revisions (e.g. after a rebase). The matcher in §3 assumes revision N+1's content shares lineage with revision N's; if `base` moves, `OLD`-side anchors especially may go `outdated` more than necessary, or in rare cases match content that only coincidentally looks the same. No special handling in v1 — a documented limitation, not a solved problem.
