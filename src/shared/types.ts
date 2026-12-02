import { z } from "zod";

export const ActorSchema = z.enum(["claude", "user"]);
export type Actor = z.infer<typeof ActorSchema>;

export const SeveritySchema = z.enum(["issue", "suggestion", "question", "nit"]);
export type Severity = z.infer<typeof SeveritySchema>;

export const IssueStatusSchema = z.enum(["open", "resolved", "wontfix"]);
export type IssueStatus = z.infer<typeof IssueStatusSchema>;

// The closed states — what a resolution records.
export const ResolutionStatusSchema = z.enum(["resolved", "wontfix"]);
export type ResolutionStatus = z.infer<typeof ResolutionStatusSchema>;

// open → complete (the user is done reviewing; the changes are ready to land
// on the real branch) → closed (finished with entirely). The alternative to
// complete is reopened: reviewing is done but the change isn't approved; it
// needs more work and will get a new review. Fixes made during the review
// are still staged on close-out, as for complete.
// Any state can be returned to open, and open can close directly.
export const ReviewStatusSchema = z.enum(["open", "complete", "reopened", "closed"]);
export type ReviewStatus = z.infer<typeof ReviewStatusSchema>;

export const SideSchema = z.enum(["NEW", "OLD"]);
export type Side = z.infer<typeof SideSchema>;

// Design doc §2: added | modified | deleted | renamed | binary.
// binary files skip full-content capture entirely — no diff, no thread-anchoring.
export const FileStatusSchema = z.enum(["added", "modified", "deleted", "renamed", "binary"]);
export type FileStatus = z.infer<typeof FileStatusSchema>;

export const AnchorStateSchema = z.enum(["current", "outdated"]);
export type AnchorState = z.infer<typeof AnchorStateSchema>;

export const NoteKindSchema = z.enum(["progress", "summary", "note"]);
export type NoteKind = z.infer<typeof NoteKindSchema>;

export const EventTypeSchema = z.enum([
  "issue_created",
  "comment_added",
  "comment_edited",
  "issue_resolved",
  "issue_reopened",
  "resolution_edited",
  "issues_ordered",
  "issue_attention_cleared",
  "issue_focused",
  "note_added",
  "revision_submitted",
  "user_done",
  "review_completed",
  "review_marked_reopened",
  "review_closed",
  "review_reopened",
]);
export type EventType = z.infer<typeof EventTypeSchema>;

export const CommentSchema = z.object({
  id: z.string(),
  author: ActorSchema,
  body: z.string(),
  createdAt: z.string(),
});
export type Comment = z.infer<typeof CommentSchema>;

export const AnchorSchema = z.object({
  revision: z.number().int().positive(),
  path: z.string(),
  side: SideSchema,
  line: z.number().int().positive(),
  endLine: z.number().int().positive().nullable(),
});
export type Anchor = z.infer<typeof AnchorSchema>;

// One place an issue points at. `anchor` is where it was filed and never
// changes; `currentAnchor` follows the code across revisions (see reanchor.ts)
// and keeps its last good revision when the code can't be found any more.
export const LocationSchema = z.object({
  anchor: AnchorSchema,
  currentAnchor: AnchorSchema,
  anchorState: AnchorStateSchema,
});
export type Location = z.infer<typeof LocationSchema>;

// How an issue was closed: what was done (or why not), by whom, and in which
// revision. Written so the outcome reads without the comments.
export const ResolutionSchema = z.object({
  status: ResolutionStatusSchema,
  body: z.string(),
  author: ActorSchema,
  revision: z.number().int().positive(),
  at: z.string(),
});
export type Resolution = z.infer<typeof ResolutionSchema>;

export const IssueSchema = z.object({
  id: z.string(),
  severity: SeveritySchema,
  status: IssueStatusSchema,
  summary: z.string(),
  // Markdown: what's wrong, why it matters, and the fix.
  detail: z.string(),
  author: ActorSchema,
  createdAt: z.string(),
  // Claude-set display order, lower first. null = unranked, which sorts after
  // ranked issues in creation order.
  priority: z.number().int().nullable(),
  locations: z.array(LocationSchema).min(1),
  suggestion: z.string().nullable(),
  // Non-null exactly when status !== "open"; reopening clears it (the event
  // log keeps the old one).
  resolution: ResolutionSchema.nullable(),
  comments: z.array(CommentSchema),
  // True when there's user input on this issue that Claude hasn't handled:
  // set by user comments/creation, cleared when Claude comments or explicitly
  // acknowledges. Independent of status.
  awaitingClaude: z.boolean(),
  // True while Claude has declared this issue his current focus (via the
  // focus_issue tool) — drives the UI's active "Claude is working" indicator,
  // vs the passive "Waiting on Claude" of awaitingClaude. Cleared when Claude
  // comments, resolves, or acknowledges the issue, or focuses another one
  // (see SINGLE_FOCUS in reviews-service).
  claudeThinking: z.boolean(),
});
export type Issue = z.infer<typeof IssueSchema>;

export const NoteSchema = z.object({
  id: z.string(),
  author: ActorSchema,
  kind: NoteKindSchema,
  body: z.string(),
  createdAt: z.string(),
});
export type Note = z.infer<typeof NoteSchema>;

// Tool-facing file summary — no content. Full old/new content + hunks are
// daemon-internal storage (see daemon/storage-types.ts), fetched by the web
// UI through a separate endpoint, never shipped through an MCP tool result.
export const RevisionFileSchema = z.object({
  path: z.string(),
  status: FileStatusSchema,
  oldPath: z.string().optional(),
  // Hash of the file's old+new content, stable across revisions when the
  // file didn't actually change — lets the UI skip refetching/re-diffing
  // untouched files on submit_revision. Optional: absent on revisions
  // persisted before this field existed.
  contentHash: z.string().optional(),
});
export type RevisionFile = z.infer<typeof RevisionFileSchema>;

export const RevisionSchema = z.object({
  number: z.number().int().positive(),
  message: z.string().nullable(),
  base: z.string(),
  head: z.string(),
  paths: z.array(z.string()),
  capturedAt: z.string(),
  files: z.array(RevisionFileSchema),
});
export type Revision = z.infer<typeof RevisionSchema>;

export const EventSchema = z.object({
  seq: z.number().int().positive(),
  createdAt: z.string(),
  actor: ActorSchema,
  type: EventTypeSchema,
  payload: z.record(z.string(), z.unknown()),
});
export type Event = z.infer<typeof EventSchema>;

export const ReviewSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: ReviewStatusSchema,
  createdAt: z.string(),
  url: z.string(),
  // Absolute path of the checkout (main or linked worktree) the review was
  // captured from. Absent on reviews created before this was recorded.
  checkout: z.string().optional(),
  revisions: z.array(RevisionSchema),
  issues: z.array(IssueSchema),
  notes: z.array(NoteSchema),
  lastSeq: z.number().int().nonnegative(),
});
export type Review = z.infer<typeof ReviewSchema>;
