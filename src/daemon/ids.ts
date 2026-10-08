import type { StoredIssue, StoredReview } from "./storage-types.js";

// Issue/comment/note ids are sequential counters scoped to their parent
// (design doc §1: "t-4", "c-1", "n-2"), tracked on _issueSeq/_noteSeq/
// _commentSeq rather than array length — edit_comment truncates comments,
// and length-based numbering would let a truncated-away id get reissued.
// Issues keep the "t-" prefix from when they were threads: existing comment
// text links "t-4", and the UI shows the number alone as "#4".
export function nextIssueId(review: StoredReview): string {
  review._issueSeq += 1;
  return `t-${review._issueSeq}`;
}

export function nextNoteId(review: StoredReview): string {
  review._noteSeq += 1;
  return `n-${review._noteSeq}`;
}

export function nextCommentId(issue: StoredIssue): string {
  issue._commentSeq += 1;
  return `c-${issue._commentSeq}`;
}
