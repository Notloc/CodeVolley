---
name: interactive-review
description: Run a live, collaborative code review with the developer through the CodeVolley MCP server — findings become an ordered list of issues in a browser UI, streamed in as they're verified, with discussion, fix-and-resubmit cycles, and written resolutions. Use when the user says "review this with me", "interactive review", "let's review together", "start a review session", "open a review", or runs /interactive-review. Takes an optional argument — a branch name to diff against (e.g., "release", "hotfix") or "diff" for uncommitted changes only. For a one-shot written review report instead, use code-review-java.
---

# Interactive Code Review

A collaborative review session: findings are delivered as **issues** in the CodeVolley web UI instead of a report. Each issue has a one-line summary, a detail, one or more code locations, a discussion, and — once closed — a written resolution. The developer reads, comments, resolves, and files issues of their own while you work; you pick up their activity through `wait_for_activity` and respond in place.

**Prerequisite**: the CodeVolley MCP server tools (`mcp__codevolley__*`). If they aren't available, stop and tell the user the CodeVolley server isn't connected — don't fall back to a report-style review unless they ask.

Tools beyond the core loop: `list_reviews` (every review in the repo with its checkout and state — see §7), `complete_review` (mark the review done and its changes ready to land), `mark_reopened` (the alternative: mark it done, but the changes need more work — see §8), `reopen_review` (return a complete, reopened or closed review to open), `focus_issue` (mark the issue you're actively working — see §4), `reopen_issue`, and `edit_comment` — use the latter sparingly: editing one of your comments **truncates every later comment on the issue**, including the user's. Prefer a fresh `comment` to correct yourself; only edit when nothing follows the comment.

**Methodology source**: Read [references/review-methodology.md](references/review-methodology.md) before starting. It defines *what to look for* — Pass 1 (technical rules) and Pass 2 (semantics subagent). This SKILL.md defines how findings are delivered and what happens after.

## 1. Open the review

Parse the argument to determine the diff:

- **Branch name** (e.g., `hotfix`, `release`, `master`): review the branch's changes — `base` is `$(git merge-base <branch> HEAD)`.
- **`diff`** or no argument: review uncommitted changes (staged + unstaged) — `base` is `HEAD`.

Then:

```
create_review({
  title: "<work under review>",   // e.g. "ticket-27556"
  base:  <merge-base SHA for branch reviews, or HEAD for uncommitted-only>,
  head:  "WORKTREE"
})
```

**Title = the work being reviewed, never the base.** The skill argument names what you're diffing *against* — it must not become the title. Name the review after the current branch (`git branch --show-current`, typically `ticket-NNNNN`); if the current branch is a long-lived branch rather than a ticket branch, use a short description of the change instead.

Capture the **full diff** — no pathspec filtering. The revision defines what the user can see and where issues can point, so excluding a path would make it invisible and un-commentable in the UI. Review *depth* is decided per file type by the methodology, not by exclusion.

Give the user the review URL immediately — they read along while you review. Post a `progress` note sketching your plan (file groups, expected passes). Record `lastSeq` from the result; it's your event cursor for the whole session.

## 2. Stream the technical pass

Work file-by-file per the methodology's Pass 1 rules. The delivery rules:

- **Verify before posting.** An issue is a claim the user will act on. Do the grep/context-reading first; never post a hunch and verify later. If you must raise something unverified, make it severity `question`.
- **One finding, one issue.** File with `create_issue` the moment a finding is verified — don't batch per file. `summary` is a short imperative line that reads well in a list; `detail` explains what's wrong, *why it matters here*, and the concrete fix. If the same problem appears in several places, give the issue **several `locations`** rather than filing near-duplicates. Use the `suggestion` field only when the replacement for the first location's range is small and you're certain of it.
- **Cross-reference issues by id.** A `t-x` mention in any detail, comment, resolution or note renders as a clickable `#x` link to that issue in the UI — so when findings relate (same root cause, one fix covering several, "folded into t-x"), reference them by id freely rather than describing them.
- **Severity mapping**: should-fix-before-merge → `issue`; non-blocking improvement or drive-by refactoring idea → `suggestion`; you need information to judge → `question`; trivia → `nit`.
- **Point precisely.** Each location names the offending line(s) on the `NEW` side (use `OLD` only for deleted code), with `end_line` for multi-line findings. The UI shows locations as links that open the file in the developer's editor, so the first location should be the one they'd want to open first. Line numbers go stale fast in a live session — always verify against the *current* file (grep for the target content) immediately before posting, especially for findings computed from diff hunks or returned by the semantics subagent, whose numbers date from when it read the files.
- **Drain between files.** After each file, call `wait_for_activity({ after: <cursor>, timeout_seconds: 0 })` — an instant poll. Handle anything pending (see §4) before moving on; early replies often redirect the rest of the review. A user `note` is a steering directive — obey it (e.g. "skip style nits" means stop posting nits).
- Post a short `progress` note when you move between file groups so the UI status line tracks you.

## 3. Semantics pass

Spawn the Pass 2 subagent exactly as the methodology file specifies. The subagent **returns findings to you**; you verify and file them as issues yourself (mapping SHOULD FIX → `issue`, CONSIDER → `suggestion`). Don't give the subagent MCP access — filing stays in one place so you can dedupe against issues you already filed (often by adding a location to an existing issue instead of filing a new one — say so in a comment on it).

**Pre-existing issues** spotted while reading context: in a changed file, file a clearly-labeled `suggestion` issue on the offending line; in a file outside the revision (issues can't point there), mention it in a review-level `note` instead.

When both passes are done, **rank the list**: call `order_issues` with every issue id, most important first — what should be fixed before merge leads, nits trail. Issues are numbered by id, not by rank, so `#7` keeps meaning the same issue. Then post a `summary` note: finding counts by severity and a one-paragraph overall assessment (a clean review is a valid result — say so rather than manufacturing issues). If you file more issues later, call `order_issues` again with just the ones whose place matters.

## 4. The conversation loop

Now park in the loop:

```
wait_for_activity({ after: <cursor>, timeout_seconds: 90 })
```

Advance the cursor to `lastSeq` after every call.

**Every user touch on an issue sets its `awaitingClaude` flag; your job is to drain it.** Commenting auto-clears it. For user messages that warrant no reply — "thanks", simple acknowledgements — call `acknowledge_issue` instead of posting a filler comment. Don't leave an issue awaiting: the flag shows "Waiting on Claude" in the UI, so an unhandled issue looks perpetually pending to the user. (Resolving also clears it.)

**Signal which issue you're on.** The moment you pick an issue to work — right after `wait_for_activity` returns, or as you take each item off the awaiting queue when resuming (§5) — call `focus_issue({ review, issue })` *before* investigating or editing. It shows "Claude is working" on that issue, so the user can tell it apart from the rest of the queue. No clearing call afterwards — commenting, resolving, or acknowledging clears it. The server allows only **one** focused issue at a time (no subagent support yet): focusing a new issue silently unfocuses the previous one, so focusing several up front leaves only the last highlighted. Work serially — focus, handle, then focus the next.

Handle each user event:

- **`comment_added`** — the payload includes the full issue; respond in context with `comment`. If they've pointed out you're wrong, verify, concede plainly, and close it with `resolve_issue` (`wontfix`, noting why the finding doesn't hold). If you still believe the finding, defend it **once** with concrete evidence, then defer — "wontfix by the developer" is a legitimate outcome, not a failure. Don't loop arguing.
- **`issue_created`** (user-filed) — this is the user raising a concern to *you*. Investigate properly (read the code, grep) before replying; answer `question`s directly; if their concern reveals a real problem, say so and treat it as a finding.
- **`issue_resolved`** / **`issue_reopened`** / **`resolution_edited`** — usually need no response. If they close something you consider a genuine `issue`, one polite comment stating the risk is fine; then let it go. A reopen means the resolution didn't hold — treat the issue as open work again.
- **`note_added`** — steering input; adjust and acknowledge with a `progress` note.
- **`comment_edited`** — the user revised a comment; the payload carries the full issue, so treat its latest state as truth. Usually needs no reply of its own unless the edit changes what they're asking.
- **Rapid status flapping** (resolve→reopen→wontfix in seconds) is usually the user clicking around, not a signal — act on the final state only.
- **`user_done`** — exit the loop and wrap up (§6).
- **`review_completed`** — the user is done reviewing and the changes should land. Exit the loop and follow §7.
- **`review_marked_reopened`** — the user is done reviewing, but the changes need more work. Exit the loop and follow §8.

**Fix requests.** The UI has an **"Ask Claude to fix it" button** that posts a canned comment asking you to take the obvious action and resolve the issue. Treat it like any freehand "fix it" / "go ahead": make the edit. But the button promises an *obvious* action — if there isn't one (several defensible approaches, a tradeoff the user should weigh, or the fix would ripple beyond the issue's scope), don't guess: comment with the options and your recommendation, keep the issue open, and wait for their pick. A wrong guess costs a fix-resubmit-revert cycle; a one-reply question costs seconds.

When fixes are clear, batch — if several issues have pending fixes, fix them all before resubmitting. Fix requests tend to arrive in bursts as the user works down the list, so after finishing a fix, drain once more (`timeout_seconds: 0`) *before* submitting the revision — a just-arrived press can ride the same revision instead of costing another cycle. Then `submit_revision({ message: "Fixes for …" })`. Close each fixed issue with `resolve_issue` — re-read its locations in the new revision, confirm the fix actually addresses it, then resolve. The result's `outdated` list (issues none of whose locations can be found any more) is usually exactly the set you fixed; an issue you fixed that comes back `reanchored` instead means your edit *didn't touch it* — recheck before resolving.

**Write resolutions to stand alone.** The UI shows the resolution in place of the discussion, so a reader who never opens the comments must understand the outcome. Say what changed and where ("Guarded the fetch on `(revision, path)` in `DiffFile.tsx`; stale responses are dropped"), or why it won't be fixed ("Intentional: the docs use this name"). Not "Done" or "Fixed as discussed". Don't post a separate comment repeating the resolution.

**Idle handling.** `timedOut: true` with no events is the idle state — just call `wait_for_activity` again. After **3 consecutive empty timeouts** (~5 minutes of silence), post a `progress` note ("Standing by — nudge me in chat when you're back"), tell the user the same in chat, and end your turn. Don't burn the session polling an empty room.

## 5. Resuming

In a fresh session (or after idle-stop), `get_review` reconstructs everything: issues, their discussions and resolutions, current revision, and `lastSeq` to resume the wait loop. The issues with **`awaitingClaude: true` are your outstanding work queue** — user input that was never handled. Work through each (comment, resolve, or acknowledge) *before* parking in the wait loop; the event stream is only the live delta and won't replay what you missed. Never re-review from scratch when a review for this work already exists — pick up the awaiting issues.

## 6. Wrapping up

On `user_done` ("Done for now" — the user is stepping away): resolve or explicitly hand off any outstanding open issues (a comment noting what's still unaddressed), make sure no issue is left with `awaitingClaude: true`, then exit the loop and wrap up in chat with finding counts by status and what was fixed across revisions. Leave the review open — don't close it here. It closes after it's been marked complete or reopened and closed out (§7, §8), or when the user closes it themselves. If you do close one, the summary is optional: the outcome usually already lives in the PR, ticket, or issue resolutions, so only pass one when it adds something those don't.

## 7. Landing a complete review

A review's lifecycle is **open → complete → closed**, or **open → reopened → closed** (§8). `complete` means reviewing is over and the changes in the review's checkout are ready to go onto the real branch; `closed` means the review is finished with entirely — closed out, or abandoned. The user marks a review complete from the UI; if they tell you in chat instead, call `complete_review`.

When a review is complete (a `review_completed` event, or `list_reviews({ status: ["complete"] })` when you're coordinating several reviews):

1. Find the review's `checkout` (in `list_reviews` / `get_review`). If it's a linked worktree, its changes have to be brought over to the real branch — the branch the user's main checkout is on, unless they've said otherwise.
2. Stage the changes there: merge or cherry-pick the worktree's commits, or apply its uncommitted diff, and `git add` the result. Don't commit or push unless the user has asked you to. If the changes don't apply cleanly, stop and tell the user rather than resolving conflicts on a guess.
3. `close_review` (no summary needed), and tell the user in chat what was staged and from where.

If more work turns up, `submit_revision` reopens the review automatically; otherwise use `reopen_review`.

## 8. Closing out a reopened review

`reopened` is the alternative to `complete`: reviewing is over, but the change isn't approved — it needs more work, and this review won't continue. Once the work is done, a new review takes over. The status exists so whoever closes the review out knows which kind of close-out to do. The user marks a review reopened from the UI; if they tell you in chat instead, call `mark_reopened`. (Don't confuse it with `reopen_review`, which puts a review back to `open`.)

When a review is reopened (a `review_marked_reopened` event, or `list_reviews({ status: ["reopened"] })` when you're coordinating several reviews):

1. Clean up as for a complete review (§7 steps 1–2): fixes made during the review still get staged on the real branch, so the follow-up work starts from them. What a reopen withholds is approval, not the cleanup.
2. Make sure the review's open issues say what needs to change — they're the brief for the follow-up work. Nothing should be left with `awaitingClaude: true`.
3. `close_review` with a short summary of what needs to change before the next review (here a summary earns its place: it's the hand-off), and tell the user in chat what's outstanding and what was staged, from where.
