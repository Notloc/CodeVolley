import { existsSync } from "node:fs";
import { generateReviewId } from "../shared/id.js";
import {
  type AcknowledgeIssueRequest,
  type AcknowledgeIssueResponse,
  type AddCommentRequest,
  type AddCommentResponse,
  type CloseReviewRequest,
  type CloseReviewResponse,
  type CreateIssueRequest,
  type CreateIssueResponse,
  type CreateReviewRequest,
  type CreateReviewResponse,
  type EditCommentRequest,
  type EditCommentResponse,
  type EditResolutionRequest,
  type EditResolutionResponse,
  type FocusIssueRequest,
  type FocusIssueResponse,
  type GetFileContentRequest,
  type GetFileContentResponse,
  type GetReviewRequest,
  type ListReviewsResponse,
  type LocationInput,
  type OrderIssuesRequest,
  type OrderIssuesResponse,
  type PostNoteRequest,
  type PostNoteResponse,
  type ReopenIssueRequest,
  type ReopenIssueResponse,
  type CompleteReviewRequest,
  type CompleteReviewResponse,
  type MarkReopenedRequest,
  type MarkReopenedResponse,
  type ReopenReviewRequest,
  type ReopenReviewResponse,
  type ResolveIssueRequest,
  type ResolveIssueResponse,
  type SubmitRevisionRequest,
  type SubmitRevisionResponse,
  WAIT_FOR_ACTIVITY_DEFAULT_TIMEOUT_SECONDS,
  WAIT_FOR_ACTIVITY_MAX_TIMEOUT_SECONDS,
  type WaitForActivityRequest,
  type WaitForActivityResponse,
} from "../shared/internal-api.js";
import {
  type Actor,
  type Anchor,
  type Comment,
  type Event,
  IssueSchema,
  type Location,
  type Note,
  RevisionFileSchema,
  type Review,
} from "../shared/types.js";
import { appendEvent } from "./events.js";
import { NotFoundError, ReviewClosedError, ValidationError } from "./errors.js";
import { internContent, resolveContent } from "./content-store.js";
import { type CapturedFile, captureDiff, GitError } from "./git.js";
import { nextCommentId, nextIssueId, nextNoteId } from "./ids.js";
import { readIndex, readReview, rebuildIndex, resolveReviewId, writeReview } from "./persistence.js";
import { findAnchorLine } from "./reanchor.js";
import {
  CURRENT_SCHEMA_VERSION,
  projectReview,
  type StoredIssue,
  type StoredReview,
  type StoredRevision,
  type StoredRevisionFile,
} from "./storage-types.js";
import { isListening, isOnline, setListening, waitForReviewActivity } from "./waiters.js";

export { GitError };

export async function resolveAndReadReview(storeDir: string, idOrTitle: string): Promise<StoredReview> {
  const id = await resolveReviewId(storeDir, idOrTitle);
  if (!id) {
    const index = await readIndex(storeDir);
    const known = index.map((e) => `${e.id} ("${e.title}")`).join(", ") || "(none)";
    throw new NotFoundError(`Unknown review "${idOrTitle}". Known reviews: ${known}`);
  }
  const stored = await readReview(storeDir, id);
  if (!stored) {
    throw new NotFoundError(`Review "${id}" is indexed but its file is missing from the review store.`);
  }
  return stored;
}

function assertWritable(review: StoredReview): void {
  if (review.status === "closed") {
    throw new ReviewClosedError(review.id);
  }
}

function findIssueOrThrow(review: StoredReview, issueId: string): StoredIssue {
  const issue = review.issues.find((i) => i.id === issueId);
  if (!issue) {
    const known = review.issues.map((i) => i.id).join(", ") || "(none)";
    throw new NotFoundError(`Unknown issue "${issueId}" in review "${review.id}". Known issues: ${known}`);
  }
  return issue;
}

const latestRevisionOf = (review: StoredReview): StoredRevision => review.revisions[review.revisions.length - 1];

// Slim event payload naming the issue — full snapshots only go on creation
// and comment events, where the reader needs the content.
const issueRef = (issue: StoredIssue) => ({ issue: issue.id, summary: issue.summary });

// Turns a fresh capture into stored files, interning each side's content into
// the review's shared blob pool (mutated in place). Files that didn't change
// between revisions hash to the same ref and so cost nothing beyond the first
// copy — see content-store.ts.
function toStoredFiles(files: CapturedFile[], blobs: Record<string, string>): StoredRevisionFile[] {
  return files.map((f) => ({
    path: f.path,
    status: f.status,
    oldPath: f.oldPath,
    contentHash: f.contentHash,
    oldRef: internContent(blobs, f.oldContent),
    newRef: internContent(blobs, f.newContent),
    patchRef: internContent(blobs, f.patch),
    oldLines: f.oldLines,
    newLines: f.newLines,
  }));
}

// `checkout` is the working tree to capture from — already validated by the
// caller as belonging to the repository this store serves.
export async function createReview(
  storeDir: string,
  req: CreateReviewRequest,
  checkout: string,
  port: number,
): Promise<CreateReviewResponse> {
  const capture = await captureDiff(checkout, req.base, req.head, req.paths ?? []);
  const blobs: Record<string, string> = {};

  let id: string;
  for (;;) {
    id = generateReviewId();
    if (!(await readReview(storeDir, id))) break;
  }

  const now = new Date().toISOString();
  const url = `http://localhost:${port}/review/${id}`;

  const revision: StoredRevision = {
    number: 1,
    message: null,
    base: capture.resolvedBase,
    head: capture.resolvedHead,
    paths: req.paths ?? [],
    capturedAt: now,
    files: toStoredFiles(capture.files, blobs),
  };

  const review: StoredReview = {
    id,
    title: req.title,
    status: "open",
    createdAt: now,
    url,
    checkout,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    revisions: [revision],
    issues: [],
    notes: [],
    events: [],
    blobs,
    lastSeq: 0,
    _issueSeq: 0,
    _noteSeq: 0,
  };

  await writeReview(storeDir, review);

  return {
    id,
    url,
    revision: 1,
    files: RevisionFileSchema.array().parse(revision.files),
    lastSeq: 0,
  };
}

export type GetReviewResult = { ok: true; review: Review } | { ok: false; error: string };

// The multi-review picker (design doc §5): every review persisted under
// .codevolley/, newest first.
export async function listReviews(storeDir: string): Promise<ListReviewsResponse> {
  let index = await readIndex(storeDir);
  // Indexes written before stats existed get rebuilt once from the files.
  if (index.some((e) => !e.stats)) index = await rebuildIndex(storeDir);
  const online = isOnline();
  return [...index]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((e) => ({ ...e, listening: isListening(e.id), online }));
}

export async function getReview(storeDir: string, req: GetReviewRequest): Promise<GetReviewResult> {
  const id = await resolveReviewId(storeDir, req.review);
  if (!id) {
    const index = await readIndex(storeDir);
    const known = index.map((e) => `${e.id} ("${e.title}")`).join(", ") || "(none)";
    return { ok: false, error: `Unknown review "${req.review}". Known reviews: ${known}` };
  }

  const stored = await readReview(storeDir, id);
  if (!stored) {
    return { ok: false, error: `Review "${id}" is indexed but its file is missing from .codevolley/reviews/.` };
  }

  const wantsFilter = req.status !== undefined || (req.path !== undefined && req.path !== null);
  const filtered: StoredReview = wantsFilter
    ? {
        ...stored,
        issues: stored.issues.filter(
          (i) =>
            (req.status === undefined || req.status.includes(i.status)) &&
            (req.path === undefined ||
              req.path === null ||
              i.locations.some((l) => l.anchor.path === req.path || l.currentAnchor.path === req.path)),
        ),
      }
    : stored;

  return { ok: true, review: projectReview(filtered) };
}

// Validates one location against the latest revision and turns it into an
// anchor there (design doc §3: anchors are always filed on the latest revision).
function anchorFor(review: StoredReview, loc: LocationInput): Anchor {
  const latestRevision = latestRevisionOf(review);
  const file = latestRevision.files.find((f) => f.path === loc.path);
  if (!file) {
    const known = latestRevision.files.map((f) => f.path).join(", ") || "(none)";
    throw new ValidationError(`Path "${loc.path}" is not in revision ${latestRevision.number}. Valid paths: ${known}`);
  }
  if (file.status === "binary") {
    throw new ValidationError(`"${loc.path}" is a binary file — it has no line content to point an issue at.`);
  }

  const side = loc.side ?? "NEW";
  const content = resolveContent(review.blobs, side === "NEW" ? file.newRef : file.oldRef);
  // A hunked large file has no full content stored; its real line count was
  // captured alongside the patch, so range-checking still works.
  const lineCount = content !== null ? content.split("\n").length : side === "NEW" ? file.newLines : file.oldLines;
  if (lineCount === null) {
    throw new ValidationError(`"${loc.path}" has no ${side} content in revision ${latestRevision.number} (file is ${file.status}).`);
  }
  if (loc.line < 1 || loc.line > lineCount) {
    throw new ValidationError(`Line ${loc.line} is out of range for "${loc.path}" (${side} side has ${lineCount} lines).`);
  }
  if (loc.end_line != null && (loc.end_line < loc.line || loc.end_line > lineCount)) {
    throw new ValidationError(`end_line ${loc.end_line} is out of range for "${loc.path}" (${side} side has ${lineCount} lines).`);
  }

  return { revision: latestRevision.number, path: loc.path, side, line: loc.line, endLine: loc.end_line ?? null };
}

export async function createIssue(storeDir: string, req: CreateIssueRequest, actor: Actor): Promise<CreateIssueResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);
  assertWritable(review);

  const locations: Location[] = req.locations.map((loc) => {
    const anchor = anchorFor(review, loc);
    return { anchor, currentAnchor: anchor, anchorState: "current" };
  });

  const issue: StoredIssue = {
    id: nextIssueId(review),
    severity: req.severity,
    status: "open",
    summary: req.summary,
    detail: req.detail,
    author: actor,
    createdAt: new Date().toISOString(),
    priority: req.priority ?? null,
    locations,
    suggestion: req.suggestion ?? null,
    resolution: null,
    comments: [],
    // A user-filed issue needs Claude's attention; one Claude files is
    // awaiting the user, not Claude.
    awaitingClaude: actor === "user",
    claudeThinking: false,
    _commentSeq: 0,
  };
  review.issues.push(issue);

  appendEvent(review, actor, "issue_created", IssueSchema.parse(issue));
  await writeReview(storeDir, review);

  return { issue: issue.id };
}

export async function addComment(storeDir: string, req: AddCommentRequest, actor: Actor): Promise<AddCommentResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);
  assertWritable(review);
  const issue = findIssueOrThrow(review, req.issue);

  const comment: Comment = { id: nextCommentId(issue), author: actor, body: req.body, createdAt: new Date().toISOString() };
  issue.comments.push(comment);
  // A user comment reopens the need for Claude's attention; a Claude comment
  // clears it (it's now the user's turn) and ends his "thinking".
  issue.awaitingClaude = actor === "user";
  if (actor === "claude") issue.claudeThinking = false;
  appendEvent(review, actor, "comment_added", { issue: IssueSchema.parse(issue), comment });

  await writeReview(storeDir, review);
  return { issue: issue.id, comment: comment.id };
}

// Truncates the issue's comments: every comment after the edited one is
// discarded (design doc §3: edit_comment). Only the comment's own author may
// edit it.
export async function editComment(storeDir: string, req: EditCommentRequest, actor: Actor): Promise<EditCommentResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);
  assertWritable(review);
  const issue = findIssueOrThrow(review, req.issue);

  const idx = issue.comments.findIndex((c) => c.id === req.comment);
  if (idx === -1) {
    const known = issue.comments.map((c) => c.id).join(", ") || "(none)";
    throw new NotFoundError(`Unknown comment "${req.comment}" on issue "${issue.id}". Known comments: ${known}`);
  }
  const target = issue.comments[idx];
  if (target.author !== actor) {
    throw new ValidationError(`Comment "${req.comment}" was authored by "${target.author}", not "${actor}" — edit_comment can only edit the caller's own comments.`);
  }

  const truncated = issue.comments.slice(idx + 1).map((c) => c.id);
  target.body = req.body;
  issue.comments = issue.comments.slice(0, idx + 1);

  appendEvent(review, actor, "comment_edited", { issue: IssueSchema.parse(issue), comment: target, truncated });
  await writeReview(storeDir, review);

  return { issue: issue.id, comments: issue.comments };
}

// Closes an issue with a note saying what was done or why not. Resolving an
// already-closed issue replaces its resolution.
export async function resolveIssue(storeDir: string, req: ResolveIssueRequest, actor: Actor): Promise<ResolveIssueResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);
  assertWritable(review);
  const issue = findIssueOrThrow(review, req.issue);

  issue.status = req.status;
  issue.resolution = {
    status: req.status,
    body: req.resolution,
    author: actor,
    revision: latestRevisionOf(review).number,
    at: new Date().toISOString(),
  };
  // A closed issue no longer awaits Claude, and closing it ends any thinking.
  issue.awaitingClaude = false;
  issue.claudeThinking = false;
  appendEvent(review, actor, "issue_resolved", { ...issueRef(issue), status: issue.status, resolution: issue.resolution });

  await writeReview(storeDir, review);
  return { issue: issue.id, resolution: issue.resolution };
}

export async function reopenIssue(storeDir: string, req: ReopenIssueRequest, actor: Actor): Promise<ReopenIssueResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);
  assertWritable(review);
  const issue = findIssueOrThrow(review, req.issue);
  if (issue.status === "open") {
    throw new ValidationError(`Issue "${issue.id}" is already open.`);
  }

  issue.status = "open";
  issue.resolution = null;
  // A user reopening an issue is asking for Claude again.
  issue.awaitingClaude = actor === "user";
  if (actor === "claude") issue.claudeThinking = false;
  appendEvent(review, actor, "issue_reopened", issueRef(issue));

  await writeReview(storeDir, review);
  return { issue: issue.id, status: "open" };
}

// Rewrites a closed issue's resolution note in place; author and revision
// move to whoever edited it and when, since the note now speaks for them.
export async function editResolution(
  storeDir: string,
  req: EditResolutionRequest,
  actor: Actor,
): Promise<EditResolutionResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);
  assertWritable(review);
  const issue = findIssueOrThrow(review, req.issue);
  if (!issue.resolution) {
    throw new ValidationError(`Issue "${issue.id}" is open — resolve it with a note instead of editing one.`);
  }

  issue.resolution = { ...issue.resolution, body: req.body, author: actor, at: new Date().toISOString() };
  appendEvent(review, actor, "resolution_edited", { ...issueRef(issue), resolution: issue.resolution });

  await writeReview(storeDir, review);
  return { issue: issue.id, resolution: issue.resolution };
}

// Ranks issues for display: listed ids get priorities 1..n in the given
// order, every other issue follows in its existing order.
export async function orderIssues(storeDir: string, req: OrderIssuesRequest, actor: Actor): Promise<OrderIssuesResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);
  assertWritable(review);

  const listed = req.issues.map((id) => findIssueOrThrow(review, id));
  if (new Set(req.issues).size !== req.issues.length) {
    throw new ValidationError("order_issues lists the same issue more than once.");
  }
  const rest = sortByPriority(review.issues.filter((i) => !listed.includes(i)));
  const order = [...listed, ...rest];
  order.forEach((issue, idx) => {
    issue.priority = idx + 1;
  });

  appendEvent(review, actor, "issues_ordered", { order: order.map((i) => i.id) });
  await writeReview(storeDir, review);
  return { order: order.map((i) => i.id) };
}

// Ranked issues first by priority, then unranked ones; ties keep creation
// order (ids are sequential, so array order is creation order).
function sortByPriority(issues: StoredIssue[]): StoredIssue[] {
  return [...issues].sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity));
}

// Clears the "awaiting Claude" flag without adding a comment — for when the
// user's message warrants no reply. No-op on status.
export async function acknowledgeIssue(
  storeDir: string,
  req: AcknowledgeIssueRequest,
  actor: Actor,
): Promise<AcknowledgeIssueResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);
  assertWritable(review);
  const issue = findIssueOrThrow(review, req.issue);

  issue.awaitingClaude = false;
  issue.claudeThinking = false;
  appendEvent(review, actor, "issue_attention_cleared", issueRef(issue));

  await writeReview(storeDir, review);
  return { issue: issue.id, awaitingClaude: issue.awaitingClaude };
}

// One issue at a time: focusing an issue steals focus from every other.
// Flip to false if parallel sessions/subagents ever work issues
// concurrently — everything downstream already handles multiple flags.
const SINGLE_FOCUS = true;

// Claude declares the issue he's turning his attention to (the UI's "Claude
// is working" indicator). The flag ends when he comments, resolves, or
// acknowledges the issue — or focuses the next one.
export async function focusIssue(storeDir: string, req: FocusIssueRequest, actor: Actor): Promise<FocusIssueResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);
  assertWritable(review);
  const issue = findIssueOrThrow(review, req.issue);

  const unfocused: string[] = [];
  if (SINGLE_FOCUS) {
    for (const other of review.issues) {
      if (other.id !== issue.id && other.claudeThinking) {
        other.claudeThinking = false;
        unfocused.push(other.id);
      }
    }
  }
  issue.claudeThinking = true;
  appendEvent(review, actor, "issue_focused", { ...issueRef(issue), unfocused });

  await writeReview(storeDir, review);
  return { issue: issue.id, claudeThinking: true, unfocused };
}

export async function postNote(storeDir: string, req: PostNoteRequest, actor: Actor): Promise<PostNoteResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);
  assertWritable(review);

  const note: Note = { id: nextNoteId(review), author: actor, kind: req.kind, body: req.body, createdAt: new Date().toISOString() };
  review.notes.push(note);
  appendEvent(review, actor, "note_added", note);

  await writeReview(storeDir, review);
  return { note: note.id };
}

// Sets status closed, posting the summary (if any) as a `summary` note
// (design doc §3: close_review). No writable guard — closing an
// already-closed review is a harmless no-op re-close, not an error.
export async function closeReview(storeDir: string, req: CloseReviewRequest, actor: Actor): Promise<CloseReviewResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);

  const summary = req.summary?.trim() || null;
  if (summary) {
    const note: Note = { id: nextNoteId(review), author: actor, kind: "summary", body: summary, createdAt: new Date().toISOString() };
    review.notes.push(note);
  }
  review.status = "closed";

  appendEvent(review, actor, "review_closed", { summary });
  await writeReview(storeDir, review);

  return { review: review.id, status: "closed" };
}

// Ends reviewing with a verdict. Closed reviews must be reopened first;
// repeating the current verdict is a no-op.
async function finishReview(
  storeDir: string,
  reviewRef: string,
  actor: Actor,
  status: "complete" | "reopened",
  eventType: "review_completed" | "review_marked_reopened",
): Promise<string> {
  const review = await resolveAndReadReview(storeDir, reviewRef);
  assertWritable(review);
  if (review.status !== status) {
    review.status = status;
    appendEvent(review, actor, eventType, {});
    await writeReview(storeDir, review);
  }
  return review.id;
}

// Marks the review done and its changes ready to land.
export async function completeReview(storeDir: string, req: CompleteReviewRequest, actor: Actor): Promise<CompleteReviewResponse> {
  const id = await finishReview(storeDir, req.review, actor, "complete", "review_completed");
  return { review: id, status: "complete" };
}

// The alternative to complete: reviewing is done, but the changes need more
// work first. The next submitted revision puts the review back in review.
export async function markReopened(storeDir: string, req: MarkReopenedRequest, actor: Actor): Promise<MarkReopenedResponse> {
  const id = await finishReview(storeDir, req.review, actor, "reopened", "review_marked_reopened");
  return { review: id, status: "reopened" };
}

export async function reopenReview(storeDir: string, req: ReopenReviewRequest, actor: Actor): Promise<ReopenReviewResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);

  review.status = "open";
  appendEvent(review, actor, "review_reopened", {});
  await writeReview(storeDir, review);

  return { review: review.id, status: "open" };
}

// Long-polls the event log for actor:user events past `after` (design doc
// §3: wait_for_activity). Re-reads from disk each wake because writeReview
// is the sole writer and its atomic rename means every read sees a fully
// consistent snapshot — never a torn write.
export async function waitForActivity(storeDir: string, req: WaitForActivityRequest): Promise<WaitForActivityResponse> {
  const timeoutSeconds = Math.min(req.timeout_seconds ?? WAIT_FOR_ACTIVITY_DEFAULT_TIMEOUT_SECONDS, WAIT_FOR_ACTIVITY_MAX_TIMEOUT_SECONDS);
  const deadline = Date.now() + timeoutSeconds * 1000;

  const initial = await resolveAndReadReview(storeDir, req.review);
  if (req.after > initial.lastSeq) {
    throw new ValidationError(
      `"after" (${req.after}) is greater than review "${initial.id}"'s current lastSeq (${initial.lastSeq}) — a cursor from the future indicates a bug.`,
    );
  }

  setListening(initial.id, true);
  try {
    let review = initial;
    for (;;) {
      const userEvents = review.events.filter((e) => e.seq > req.after && e.actor === "user");
      if (userEvents.length > 0) {
        return { events: userEvents, lastSeq: review.lastSeq, timedOut: false };
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return { events: [], lastSeq: review.lastSeq, timedOut: true };
      }

      await waitForReviewActivity(review.id, remainingMs);
      review = await resolveAndReadReview(storeDir, req.review);
    }
  } finally {
    setListening(initial.id, false);
  }
}

// Presence (design doc §5) — whether a wait_for_activity call is currently
// parked on this review. Resolves id-or-title first since `isListening` is
// keyed by canonical review id.
export async function getPresence(storeDir: string, reviewIdOrTitle: string): Promise<{ listening: boolean; online: boolean }> {
  const review = await resolveAndReadReview(storeDir, reviewIdOrTitle);
  return { listening: isListening(review.id), online: isOnline() };
}

// The persisted event log, for the web UI's activity timeline. projectReview
// strips events from the review payload (they're storage detail for the
// tools), so the UI fetches them separately.
export async function getReviewEvents(storeDir: string, reviewIdOrTitle: string): Promise<Event[]> {
  const review = await resolveAndReadReview(storeDir, reviewIdOrTitle);
  return review.events;
}

// Captures a new immutable revision and re-anchors issue locations (design doc
// §3: submit_revision). base/head/paths default to the previous revision's
// values — WORKTREE is always re-captured fresh even when unchanged.
// Submitting to a closed review reopens it implicitly, since submitting new
// work is itself an unambiguous signal to reopen.
// The new revision is captured from the checkout the review was created in;
// `defaultCheckout` covers reviews that predate checkouts being recorded.
export async function submitRevision(
  storeDir: string,
  req: SubmitRevisionRequest,
  actor: Actor,
  defaultCheckout: string,
): Promise<SubmitRevisionResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);
  const previous = review.revisions[review.revisions.length - 1];

  const checkout = review.checkout ?? defaultCheckout;
  if (!existsSync(checkout)) {
    throw new ValidationError(
      `Review "${review.id}" was captured from ${checkout}, which no longer exists (worktree removed?). Its existing revisions are still readable, but a new one can't be captured.`,
    );
  }

  const base = req.base ?? previous.base;
  const head = req.head ?? previous.head;
  const paths = req.paths ?? previous.paths;
  const capture = await captureDiff(checkout, base, head, paths);

  const newRevision: StoredRevision = {
    number: previous.number + 1,
    message: req.message,
    base: capture.resolvedBase,
    head: capture.resolvedHead,
    paths,
    capturedAt: new Date().toISOString(),
    files: toStoredFiles(capture.files, review.blobs),
  };
  review.revisions.push(newRevision);

  // New work puts a complete, reopened or closed review back in review.
  if (review.status !== "open") {
    review.status = "open";
    appendEvent(review, actor, "review_reopened", {});
  }

  const reanchored: { issue: string; path: string; line: number }[] = [];
  const outdated: string[] = [];

  // Every location is retried against the new revision, including ones already outdated: their
  // currentAnchor still names the last revision where the content was found, and that blob is kept,
  // so a later revision that restores the content re-anchors them. An issue joins `outdated` only
  // when this submission leaves all of its locations outdated — that list is the caller's work queue,
  // and an issue that can still be found somewhere hasn't been dealt with.
  for (const issue of review.issues) {
    const wasOutdated = issue.locations.every((l) => l.anchorState === "outdated");

    for (const loc of issue.locations) {
      const sourceRevision = review.revisions.find((r) => r.number === loc.currentAnchor.revision);
      const newLine = sourceRevision ? findAnchorLine(sourceRevision, newRevision, loc.currentAnchor, review.blobs) : null;

      if (newLine === null) {
        loc.anchorState = "outdated";
        continue;
      }

      const span = loc.currentAnchor.endLine !== null ? loc.currentAnchor.endLine - loc.currentAnchor.line : null;
      loc.currentAnchor = {
        revision: newRevision.number,
        path: loc.currentAnchor.path,
        side: loc.currentAnchor.side,
        line: newLine,
        endLine: span !== null ? newLine + span : null,
      };
      loc.anchorState = "current";
      reanchored.push({ issue: issue.id, path: loc.currentAnchor.path, line: newLine });
    }

    if (!wasOutdated && issue.locations.every((l) => l.anchorState === "outdated")) {
      outdated.push(issue.id);
    }
  }

  appendEvent(review, actor, "revision_submitted", { revision: newRevision.number });
  await writeReview(storeDir, review);

  return {
    revision: newRevision.number,
    files: RevisionFileSchema.array().parse(newRevision.files),
    reanchored,
    outdated,
  };
}

export async function getFileContent(storeDir: string, req: GetFileContentRequest): Promise<GetFileContentResponse> {
  const review = await resolveAndReadReview(storeDir, req.review);

  const revision = review.revisions.find((r) => r.number === req.revision);
  if (!revision) {
    const known = review.revisions.map((r) => r.number).join(", ") || "(none)";
    throw new NotFoundError(`Revision ${req.revision} not found in review "${review.id}". Known revisions: ${known}`);
  }

  const file = revision.files.find((f) => f.path === req.path);
  if (!file) {
    const known = revision.files.map((f) => f.path).join(", ") || "(none)";
    throw new NotFoundError(`Path "${req.path}" is not in revision ${req.revision}. Valid paths: ${known}`);
  }

  return {
    path: file.path,
    status: file.status,
    oldPath: file.oldPath,
    oldContent: resolveContent(review.blobs, file.oldRef),
    newContent: resolveContent(review.blobs, file.newRef),
    // Present for large files: the unified diff to render in place of full
    // content, plus real line counts for the "N lines not shown" separators.
    patch: resolveContent(review.blobs, file.patchRef),
    oldLines: file.oldLines,
    newLines: file.newLines,
  };
}

// UI-only signal (the "Done for now" button, §5) — no MCP tool exposes
// this; Claude just observes the user_done event via wait_for_activity.
export async function markUserDone(storeDir: string, reviewIdOrTitle: string): Promise<{ review: string }> {
  const review = await resolveAndReadReview(storeDir, reviewIdOrTitle);
  appendEvent(review, "user", "user_done", {});
  await writeReview(storeDir, review);
  return { review: review.id };
}
