import { z } from "zod";
import {
  EventSchema,
  RevisionFileSchema,
  RevisionSchema,
  IssueSchema,
  ReviewSchema,
} from "../shared/types.js";
import { ReviewStatsSchema } from "../shared/internal-api.js";

// Daemon-only on-disk shapes. Supersets of the tool-facing types in
// shared/types.ts — full file content for diff rendering, plus bookkeeping
// counters for id generation. Never returned directly from an MCP tool or
// the internal API; project down to the public shape with `projectReview`
// below, which relies on zod's default behavior of stripping unrecognized
// keys when parsing through the narrower public schema.

export const StoredRevisionFileSchema = RevisionFileSchema.extend({
  // Refs into the review's content-addressed `blobs` pool, resolved via
  // content-store.ts. null for added (oldRef), deleted (newRef), or binary
  // (both) files — and both null for a large "hunked" file, whose content
  // lives only as a unified diff in `patchRef` (see git.ts LARGE_FILE_BYTES).
  oldRef: z.string().nullable(),
  newRef: z.string().nullable(),
  // Set only for hunked files: a ref to the stored unified diff, plus the real
  // line counts (the patch shows only slivers) for location range-checking.
  // Defaulted so files captured before hunking existed still parse.
  patchRef: z.string().nullable().default(null),
  oldLines: z.number().int().nonnegative().nullable().default(null),
  newLines: z.number().int().nonnegative().nullable().default(null),
});
export type StoredRevisionFile = z.infer<typeof StoredRevisionFileSchema>;

export const StoredRevisionSchema = RevisionSchema.extend({
  files: z.array(StoredRevisionFileSchema),
});
export type StoredRevision = z.infer<typeof StoredRevisionSchema>;

export const StoredIssueSchema = IssueSchema.extend({
  // Comment ids are "c-<n>" scoped to this counter, not comments.length —
  // edit_comment truncates the comments array, and reusing length would
  // let a truncated-away id get handed out again.
  _commentSeq: z.number().int().nonnegative(),
});
export type StoredIssue = z.infer<typeof StoredIssueSchema>;

// Bumped whenever the stored shape changes in a way zod defaults can't
// absorb (renames, restructuring). readReview runs migrate.ts first, so
// everything past it only ever sees this version.
export const CURRENT_SCHEMA_VERSION = 3;

export const StoredReviewSchema = ReviewSchema.extend({
  schemaVersion: z.literal(CURRENT_SCHEMA_VERSION),
  revisions: z.array(StoredRevisionSchema),
  issues: z.array(StoredIssueSchema),
  events: z.array(EventSchema),
  // Content-addressed pool shared by every revision's files — see
  // content-store.ts. Defaulted so a review persisted before this field
  // existed still parses (with no blobs, its files just resolve to null).
  blobs: z.record(z.string(), z.string()).default({}),
  _issueSeq: z.number().int().nonnegative(),
  _noteSeq: z.number().int().nonnegative(),
});
export type StoredReview = z.infer<typeof StoredReviewSchema>;

// Strips storage-only fields (full file content, _-prefixed counters, events)
// down to the tool-facing Review shape.
export function projectReview(stored: StoredReview) {
  return ReviewSchema.parse(stored);
}

export const ReviewIndexEntrySchema = z.object({
  id: z.string(),
  title: z.string(),
  status: ReviewSchema.shape.status,
  createdAt: z.string(),
  checkout: z.string().optional(),
  // Absent in indexes written before stats existed; listReviews rebuilds.
  stats: ReviewStatsSchema.optional(),
});
export type ReviewIndexEntry = z.infer<typeof ReviewIndexEntrySchema>;

export const ReviewIndexSchema = z.array(ReviewIndexEntrySchema);
export type ReviewIndex = z.infer<typeof ReviewIndexSchema>;
