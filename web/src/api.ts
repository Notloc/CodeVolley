import type { Section } from "./sections.js";
import type { Comment, FileContent, Resolution, ResolutionStatus, Review, ReviewEvent, ReviewSummary, Severity, Side } from "./types.js";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as T;
}

const jsonPost = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export function listReviews(): Promise<ReviewSummary[]> {
  return request(`/internal/reviews`);
}

export function getConfig(): Promise<{ sections: Section[]; repoRoot: string }> {
  return request(`/api/config`);
}

export function getReview(idOrTitle: string): Promise<Review> {
  return request(`/internal/reviews/${encodeURIComponent(idOrTitle)}`);
}

export function getFileContent(reviewId: string, revision: number, path: string): Promise<FileContent> {
  return request(
    `/api/reviews/${encodeURIComponent(reviewId)}/revisions/${revision}/file?path=${encodeURIComponent(path)}`,
  );
}

export interface LocationInput {
  path: string;
  line: number;
  end_line?: number | null;
  side?: Side;
}

const issuePath = (reviewId: string, issueId: string) =>
  `/api/reviews/${encodeURIComponent(reviewId)}/issues/${encodeURIComponent(issueId)}`;

const jsonPut = (body: unknown): RequestInit => ({
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export function createIssue(
  reviewId: string,
  input: { severity: Severity; summary: string; detail: string; locations: LocationInput[] },
): Promise<{ issue: string }> {
  return request(`/api/reviews/${encodeURIComponent(reviewId)}/issues`, jsonPost(input));
}

export function addComment(reviewId: string, issueId: string, body: string): Promise<{ issue: string; comment: string }> {
  return request(`${issuePath(reviewId, issueId)}/comments`, jsonPost({ body }));
}

export function editComment(
  reviewId: string,
  issueId: string,
  commentId: string,
  body: string,
): Promise<{ issue: string; comments: Comment[] }> {
  return request(`${issuePath(reviewId, issueId)}/comments/${encodeURIComponent(commentId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body }),
  });
}

export function resolveIssue(
  reviewId: string,
  issueId: string,
  status: ResolutionStatus,
  resolution: string,
): Promise<{ issue: string; resolution: Resolution }> {
  return request(`${issuePath(reviewId, issueId)}/resolve`, jsonPost({ status, resolution }));
}

export function reopenIssue(reviewId: string, issueId: string): Promise<{ issue: string; status: "open" }> {
  return request(`${issuePath(reviewId, issueId)}/reopen`, jsonPost({}));
}

export function editResolution(reviewId: string, issueId: string, body: string): Promise<{ issue: string; resolution: Resolution }> {
  return request(`${issuePath(reviewId, issueId)}/resolution`, jsonPut({ body }));
}

export function postNote(reviewId: string, kind: "note", body: string): Promise<{ note: string }> {
  return request(`/api/reviews/${encodeURIComponent(reviewId)}/notes`, jsonPost({ kind, body }));
}

export function closeReview(reviewId: string, summary?: string): Promise<{ review: string; status: "closed" }> {
  return request(`/api/reviews/${encodeURIComponent(reviewId)}/close`, jsonPost(summary ? { summary } : {}));
}

export function completeReview(reviewId: string): Promise<{ review: string; status: "complete" }> {
  return request(`/api/reviews/${encodeURIComponent(reviewId)}/complete`, jsonPost({}));
}

export function markReopened(reviewId: string): Promise<{ review: string; status: "reopened" }> {
  return request(`/api/reviews/${encodeURIComponent(reviewId)}/mark-reopened`, jsonPost({}));
}

export function reopenReview(reviewId: string): Promise<{ review: string; status: "open" }> {
  return request(`/api/reviews/${encodeURIComponent(reviewId)}/reopen`, jsonPost({}));
}

export function markDone(reviewId: string): Promise<{ review: string }> {
  return request(`/api/reviews/${encodeURIComponent(reviewId)}/done`, jsonPost({}));
}

export function getPresence(reviewId: string): Promise<{ listening: boolean; online: boolean }> {
  return request(`/api/reviews/${encodeURIComponent(reviewId)}/presence`);
}

export function getEvents(reviewId: string): Promise<ReviewEvent[]> {
  return request(`/api/reviews/${encodeURIComponent(reviewId)}/events`);
}

export function subscribeToReviewStream(reviewId: string, after: number, onEvent: (event: ReviewEvent) => void): () => void {
  const source = new EventSource(`/api/reviews/${encodeURIComponent(reviewId)}/stream?after=${after}`);
  const handler = (e: MessageEvent) => onEvent(JSON.parse(e.data));
  const types: ReviewEvent["type"][] = [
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
  ];
  for (const type of types) source.addEventListener(type, handler);
  return () => source.close();
}
