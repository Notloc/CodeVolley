import { z } from "zod";
import {
  CommentSchema,
  EventSchema,
  IssueStatusSchema,
  NoteKindSchema,
  ResolutionSchema,
  ResolutionStatusSchema,
  RevisionFileSchema,
  ReviewSchema,
  SeveritySchema,
  SideSchema,
} from "./types.js";

// Request/response contracts for the adapter -> daemon internal HTTP API.
// The MCP adapter proxies each tool call to these; keeping them as a shared
// schema module means adapter and daemon can never drift on the wire shape.

// Per-workspace UI config (lives at .codevolley/config.json). Optional — the
// UI behaves normally when absent. Sections group the file tree by path
// pattern, ordered by priority (ascending: 1 shows first).
export const WorkspaceSectionSchema = z.object({
  name: z.string().min(1),
  pattern: z.string().min(1),
  priority: z.number(),
});
export type WorkspaceSection = z.infer<typeof WorkspaceSectionSchema>;

export const WorkspaceConfigSchema = z.object({
  sections: z.array(WorkspaceSectionSchema).default([]),
  // Pins the daemon port for this repository; see shared/workspace.ts for precedence.
  port: z.number().int().min(1).max(65535).optional(),
});
export type WorkspaceConfig = z.infer<typeof WorkspaceConfigSchema>;

// A glance at a review's state for the overview cards, precomputed whenever
// the review is written so listing never has to open every review file.
export const ReviewStatsSchema = z.object({
  // Last event (or creation) time; closedAt is when it was last closed.
  updatedAt: z.string(),
  // When it entered its current complete / reopened state, else null.
  completedAt: z.string().nullable().default(null),
  closedAt: z.string().nullable(),
  revisions: z.number().int().nonnegative(),
  files: z.number().int().nonnegative(),
  issues: z.object({
    total: z.number().int().nonnegative(),
    open: z.number().int().nonnegative(),
    // Open issues where it's the user's move vs. Claude's (awaitingClaude).
    needsYou: z.number().int().nonnegative(),
    awaitingClaude: z.number().int().nonnegative(),
    resolved: z.number().int().nonnegative(),
    wontfix: z.number().int().nonnegative(),
  }),
  openBySeverity: z.record(z.string(), z.number().int().nonnegative()),
  // Any open issue Claude has flagged as being worked on right now.
  claudeThinking: z.boolean(),
  // Latest progress note while open, the closing summary once closed.
  headline: z.string().nullable(),
});
export type ReviewStats = z.infer<typeof ReviewStatsSchema>;

export const ReviewSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  status: ReviewSchema.shape.status,
  createdAt: z.string(),
  // Absent on reviews created before checkouts were recorded.
  checkout: z.string().optional(),
  stats: ReviewStatsSchema.optional(),
  // Live presence, filled in at list time (never persisted).
  listening: z.boolean().optional(),
  online: z.boolean().optional(),
});
export type ReviewSummary = z.infer<typeof ReviewSummarySchema>;

export const ListReviewsResponseSchema = z.array(ReviewSummarySchema);
export type ListReviewsResponse = z.infer<typeof ListReviewsResponseSchema>;

export const CreateReviewRequestSchema = z.object({
  title: z.string().min(1),
  base: z.string().min(1),
  head: z.string().min(1).default("WORKTREE"),
  paths: z.array(z.string()).optional(),
  // Absolute path of the checkout (main or linked worktree) to capture from.
  // The adapter fills this from its own cwd; defaults to the daemon's launch
  // checkout. Must belong to the repository the daemon serves.
  checkout: z.string().min(1).optional(),
});
export type CreateReviewRequest = z.infer<typeof CreateReviewRequestSchema>;

export const CreateReviewResponseSchema = z.object({
  id: z.string(),
  url: z.string(),
  revision: z.number().int().positive(),
  files: z.array(RevisionFileSchema),
  lastSeq: z.number().int().nonnegative(),
});
export type CreateReviewResponse = z.infer<typeof CreateReviewResponseSchema>;

export const GetReviewRequestSchema = z.object({
  review: z.string().min(1),
  status: z.array(IssueStatusSchema).optional(),
  // Keeps issues with any location on this path.
  path: z.string().nullable().optional(),
});
export type GetReviewRequest = z.infer<typeof GetReviewRequestSchema>;

export const GetReviewResponseSchema = ReviewSchema;
export type GetReviewResponse = z.infer<typeof GetReviewResponseSchema>;

export const LocationInputSchema = z.object({
  path: z.string().min(1),
  line: z.number().int().positive(),
  end_line: z.number().int().positive().nullable().optional(),
  side: SideSchema.optional(),
});
export type LocationInput = z.infer<typeof LocationInputSchema>;

export const CreateIssueRequestSchema = z.object({
  review: z.string().min(1),
  severity: SeveritySchema,
  summary: z.string().min(1),
  detail: z.string(),
  locations: z.array(LocationInputSchema).min(1),
  suggestion: z.string().nullable().optional(),
  priority: z.number().int().nullable().optional(),
});
export type CreateIssueRequest = z.infer<typeof CreateIssueRequestSchema>;

export const CreateIssueResponseSchema = z.object({ issue: z.string() });
export type CreateIssueResponse = z.infer<typeof CreateIssueResponseSchema>;

export const AddCommentRequestSchema = z.object({
  review: z.string().min(1),
  issue: z.string().min(1),
  body: z.string().min(1),
});
export type AddCommentRequest = z.infer<typeof AddCommentRequestSchema>;

export const AddCommentResponseSchema = z.object({ issue: z.string(), comment: z.string() });
export type AddCommentResponse = z.infer<typeof AddCommentResponseSchema>;

export const EditCommentRequestSchema = z.object({
  review: z.string().min(1),
  issue: z.string().min(1),
  comment: z.string().min(1),
  body: z.string(),
});
export type EditCommentRequest = z.infer<typeof EditCommentRequestSchema>;

export const EditCommentResponseSchema = z.object({ issue: z.string(), comments: z.array(CommentSchema) });
export type EditCommentResponse = z.infer<typeof EditCommentResponseSchema>;

export const ResolveIssueRequestSchema = z.object({
  review: z.string().min(1),
  issue: z.string().min(1),
  status: ResolutionStatusSchema,
  // What was done, or why it won't be — required so every closed issue
  // explains itself.
  resolution: z.string().min(1),
});
export type ResolveIssueRequest = z.infer<typeof ResolveIssueRequestSchema>;

export const ResolveIssueResponseSchema = z.object({ issue: z.string(), resolution: ResolutionSchema });
export type ResolveIssueResponse = z.infer<typeof ResolveIssueResponseSchema>;

export const ReopenIssueRequestSchema = z.object({
  review: z.string().min(1),
  issue: z.string().min(1),
});
export type ReopenIssueRequest = z.infer<typeof ReopenIssueRequestSchema>;

export const ReopenIssueResponseSchema = z.object({ issue: z.string(), status: z.literal("open") });
export type ReopenIssueResponse = z.infer<typeof ReopenIssueResponseSchema>;

export const EditResolutionRequestSchema = z.object({
  review: z.string().min(1),
  issue: z.string().min(1),
  body: z.string().min(1),
});
export type EditResolutionRequest = z.infer<typeof EditResolutionRequestSchema>;

export const EditResolutionResponseSchema = ResolveIssueResponseSchema;
export type EditResolutionResponse = ResolveIssueResponse;

export const OrderIssuesRequestSchema = z.object({
  review: z.string().min(1),
  // Issue ids, most important first. Unlisted issues keep their relative
  // order and follow the listed ones.
  issues: z.array(z.string().min(1)).min(1),
});
export type OrderIssuesRequest = z.infer<typeof OrderIssuesRequestSchema>;

export const OrderIssuesResponseSchema = z.object({ order: z.array(z.string()) });
export type OrderIssuesResponse = z.infer<typeof OrderIssuesResponseSchema>;

export const AcknowledgeIssueRequestSchema = z.object({
  review: z.string().min(1),
  issue: z.string().min(1),
});
export type AcknowledgeIssueRequest = z.infer<typeof AcknowledgeIssueRequestSchema>;

export const AcknowledgeIssueResponseSchema = z.object({ issue: z.string(), awaitingClaude: z.boolean() });
export type AcknowledgeIssueResponse = z.infer<typeof AcknowledgeIssueResponseSchema>;

export const FocusIssueRequestSchema = z.object({
  review: z.string().min(1),
  issue: z.string().min(1),
});
export type FocusIssueRequest = z.infer<typeof FocusIssueRequestSchema>;

export const FocusIssueResponseSchema = z.object({
  issue: z.string(),
  claudeThinking: z.boolean(),
  // Issues that lost focus because of this call (single-focus mode).
  unfocused: z.array(z.string()),
});
export type FocusIssueResponse = z.infer<typeof FocusIssueResponseSchema>;

export const PostNoteRequestSchema = z.object({
  review: z.string().min(1),
  kind: NoteKindSchema,
  body: z.string(),
});
export type PostNoteRequest = z.infer<typeof PostNoteRequestSchema>;

export const PostNoteResponseSchema = z.object({ note: z.string() });
export type PostNoteResponse = z.infer<typeof PostNoteResponseSchema>;

export const CloseReviewRequestSchema = z.object({
  review: z.string().min(1),
  // Optional: the outcome usually lives in other systems already. Empty or
  // absent closes without posting a summary note.
  summary: z.string().optional(),
});
export type CloseReviewRequest = z.infer<typeof CloseReviewRequestSchema>;

export const CloseReviewResponseSchema = z.object({ review: z.string(), status: z.literal("closed") });
export type CloseReviewResponse = z.infer<typeof CloseReviewResponseSchema>;

export const CompleteReviewRequestSchema = z.object({
  review: z.string().min(1),
});
export type CompleteReviewRequest = z.infer<typeof CompleteReviewRequestSchema>;

export const CompleteReviewResponseSchema = z.object({ review: z.string(), status: z.literal("complete") });
export type CompleteReviewResponse = z.infer<typeof CompleteReviewResponseSchema>;

export const MarkReopenedRequestSchema = z.object({
  review: z.string().min(1),
});
export type MarkReopenedRequest = z.infer<typeof MarkReopenedRequestSchema>;

export const MarkReopenedResponseSchema = z.object({ review: z.string(), status: z.literal("reopened") });
export type MarkReopenedResponse = z.infer<typeof MarkReopenedResponseSchema>;

export const ReopenReviewRequestSchema = z.object({
  review: z.string().min(1),
});
export type ReopenReviewRequest = z.infer<typeof ReopenReviewRequestSchema>;

export const ReopenReviewResponseSchema = z.object({ review: z.string(), status: z.literal("open") });
export type ReopenReviewResponse = z.infer<typeof ReopenReviewResponseSchema>;

// Design doc §3: default timeout 90s, hard cap 100s (must return before the
// MCP client's own tool-call timeout kills the call — see the `.mcp.json`
// `timeout` note in the design doc's "Startup and registration" section).
export const WAIT_FOR_ACTIVITY_DEFAULT_TIMEOUT_SECONDS = 90;
export const WAIT_FOR_ACTIVITY_MAX_TIMEOUT_SECONDS = 100;

export const WaitForActivityRequestSchema = z.object({
  review: z.string().min(1),
  after: z.number().int().nonnegative(),
  timeout_seconds: z.number().int().positive().optional(),
});
export type WaitForActivityRequest = z.infer<typeof WaitForActivityRequestSchema>;

export const WaitForActivityResponseSchema = z.object({
  events: z.array(EventSchema),
  lastSeq: z.number().int().nonnegative(),
  timedOut: z.boolean(),
});
export type WaitForActivityResponse = z.infer<typeof WaitForActivityResponseSchema>;

// UI-only: full file content is deliberately excluded from get_review's
// response (RevisionFileSchema has no content field — see shared/types.ts)
// since Claude never needs it. The browser fetches it separately, per file.
export const GetFileContentRequestSchema = z.object({
  review: z.string().min(1),
  revision: z.number().int().positive(),
  path: z.string().min(1),
});
export type GetFileContentRequest = z.infer<typeof GetFileContentRequestSchema>;

export const GetFileContentResponseSchema = z.object({
  path: z.string(),
  status: RevisionFileSchema.shape.status,
  oldPath: z.string().optional(),
  // Full content for a normal file. For a large "hunked" file these are null
  // and `patch` carries a unified diff instead, with `oldLines`/`newLines`
  // giving the real file lengths so gaps can be labelled.
  oldContent: z.string().nullable(),
  newContent: z.string().nullable(),
  patch: z.string().nullable().default(null),
  oldLines: z.number().int().nonnegative().nullable().default(null),
  newLines: z.number().int().nonnegative().nullable().default(null),
});
export type GetFileContentResponse = z.infer<typeof GetFileContentResponseSchema>;

export const SubmitRevisionRequestSchema = z.object({
  review: z.string().min(1),
  message: z.string(),
  base: z.string().min(1).optional(),
  head: z.string().min(1).optional(),
  paths: z.array(z.string()).optional(),
});
export type SubmitRevisionRequest = z.infer<typeof SubmitRevisionRequestSchema>;

export const SubmitRevisionResponseSchema = z.object({
  revision: z.number().int().positive(),
  files: z.array(RevisionFileSchema),
  reanchored: z.array(z.object({ issue: z.string(), path: z.string(), line: z.number().int().positive() })),
  // Issues whose every location went outdated on this submission — the
  // caller's work queue.
  outdated: z.array(z.string()),
});
export type SubmitRevisionResponse = z.infer<typeof SubmitRevisionResponseSchema>;

// Structured error body the daemon returns for any failed internal call —
// mirrors design doc §6 (errors should teach, not just fail).
export const ApiErrorSchema = z.object({
  error: z.string(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
