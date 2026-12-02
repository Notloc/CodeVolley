import {
  type AcknowledgeIssueRequest,
  type AcknowledgeIssueResponse,
  AcknowledgeIssueResponseSchema,
  type AddCommentRequest,
  type AddCommentResponse,
  AddCommentResponseSchema,
  ApiErrorSchema,
  type CloseReviewRequest,
  type CloseReviewResponse,
  CloseReviewResponseSchema,
  type CompleteReviewRequest,
  type CompleteReviewResponse,
  CompleteReviewResponseSchema,
  type MarkReopenedRequest,
  type MarkReopenedResponse,
  MarkReopenedResponseSchema,
  type ListReviewsResponse,
  ListReviewsResponseSchema,
  type CreateIssueRequest,
  type CreateIssueResponse,
  CreateIssueResponseSchema,
  type CreateReviewRequest,
  type CreateReviewResponse,
  CreateReviewResponseSchema,
  type EditCommentRequest,
  type EditCommentResponse,
  EditCommentResponseSchema,
  type FocusIssueRequest,
  type FocusIssueResponse,
  FocusIssueResponseSchema,
  type GetReviewRequest,
  type GetReviewResponse,
  GetReviewResponseSchema,
  type OrderIssuesRequest,
  type OrderIssuesResponse,
  OrderIssuesResponseSchema,
  type PostNoteRequest,
  type PostNoteResponse,
  PostNoteResponseSchema,
  type ReopenIssueRequest,
  type ReopenIssueResponse,
  ReopenIssueResponseSchema,
  type ReopenReviewRequest,
  type ReopenReviewResponse,
  ReopenReviewResponseSchema,
  type ResolveIssueRequest,
  type ResolveIssueResponse,
  ResolveIssueResponseSchema,
  type SubmitRevisionRequest,
  type SubmitRevisionResponse,
  SubmitRevisionResponseSchema,
  type WaitForActivityRequest,
  type WaitForActivityResponse,
  WaitForActivityResponseSchema,
} from "../shared/internal-api.js";
import { getMainRoot, getRepoRoot, resolvePort } from "../shared/workspace.js";

// Claude Code launches the adapter with the session's working directory, so
// the checkout under review is the one containing our cwd. The daemon for the
// same repository resolves its port by the same rules (shared/workspace.ts),
// which is how the two find each other without any registration step.
// Resolved once and memoised — the adapter lives exactly as long as one
// session in one checkout.
interface Location {
  // undefined when the adapter was launched outside any git checkout
  checkout: string | undefined;
  daemonUrl: string;
}
let locationPromise: Promise<Location> | undefined;
function location(): Promise<Location> {
  locationPromise ??= (async () => {
    const checkout = await getRepoRoot(process.cwd()).catch(() => undefined);
    const mainRoot = checkout === undefined ? undefined : await getMainRoot(checkout).catch(() => undefined);
    const { port } = await resolvePort(mainRoot);
    return { checkout, daemonUrl: `http://localhost:${port}` };
  })();
  return locationPromise;
}
const daemonUrl = async () => (await location()).daemonUrl;

// The adapter never spawns the daemon (design doc: "Two processes, not
// one") — this is the error every proxied tool call surfaces when it can't
// reach it, per §6.
export class DaemonUnreachableError extends Error {
  constructor(url: string) {
    super(
      `CodeVolley's UI daemon isn't running for this checkout (tried ${url}). Start it with \`codevolley serve\` from the checkout root, then retry this call.`,
    );
  }
}

export class DaemonApiError extends Error {}

async function callDaemon(path: string, init?: RequestInit): Promise<unknown> {
  const url = await daemonUrl();
  let res: Response;
  try {
    res = await fetch(`${url}${path}`, init);
  } catch {
    throw new DaemonUnreachableError(url);
  }
  const body: unknown = await res.json();
  if (!res.ok) {
    const parsed = ApiErrorSchema.safeParse(body);
    throw new DaemonApiError(parsed.success ? parsed.data.error : `Daemon returned HTTP ${res.status}`);
  }
  return body;
}

// Liveness ping (fire-and-forget): tells the daemon a Claude session is
// connected. Swallows errors — the daemon may simply not be running.
export async function heartbeat(): Promise<void> {
  try {
    await fetch(`${await daemonUrl()}/internal/heartbeat`, { method: "POST" });
  } catch {
    // daemon unreachable; nothing to do
  }
}

export async function createReview(req: CreateReviewRequest): Promise<CreateReviewResponse> {
  // Capture from the checkout this session runs in, so a worktree session
  // reviews the worktree even though the daemon serves the whole repository.
  const checkout = req.checkout ?? (await location()).checkout;
  const body = await callDaemon("/internal/reviews", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...req, checkout }),
  });
  return CreateReviewResponseSchema.parse(body);
}

export async function getReview(req: GetReviewRequest): Promise<GetReviewResponse> {
  const params = new URLSearchParams();
  if (req.status) params.set("status", req.status.join(","));
  if (req.path) params.set("path", req.path);
  const qs = params.toString();
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}${qs ? `?${qs}` : ""}`);
  return GetReviewResponseSchema.parse(body);
}

const jsonPost = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const issuePath = (review: string, issue: string) =>
  `/internal/reviews/${encodeURIComponent(review)}/issues/${encodeURIComponent(issue)}`;

export async function createIssue(req: CreateIssueRequest): Promise<CreateIssueResponse> {
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}/issues`, jsonPost(req));
  return CreateIssueResponseSchema.parse(body);
}

export async function addComment(req: AddCommentRequest): Promise<AddCommentResponse> {
  const body = await callDaemon(`${issuePath(req.review, req.issue)}/comments`, jsonPost(req));
  return AddCommentResponseSchema.parse(body);
}

export async function editComment(req: EditCommentRequest): Promise<EditCommentResponse> {
  const body = await callDaemon(`${issuePath(req.review, req.issue)}/comments/${encodeURIComponent(req.comment)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  return EditCommentResponseSchema.parse(body);
}

export async function resolveIssue(req: ResolveIssueRequest): Promise<ResolveIssueResponse> {
  const body = await callDaemon(`${issuePath(req.review, req.issue)}/resolve`, jsonPost(req));
  return ResolveIssueResponseSchema.parse(body);
}

export async function reopenIssue(req: ReopenIssueRequest): Promise<ReopenIssueResponse> {
  const body = await callDaemon(`${issuePath(req.review, req.issue)}/reopen`, jsonPost(req));
  return ReopenIssueResponseSchema.parse(body);
}

export async function orderIssues(req: OrderIssuesRequest): Promise<OrderIssuesResponse> {
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}/issues/order`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  return OrderIssuesResponseSchema.parse(body);
}

export async function acknowledgeIssue(req: AcknowledgeIssueRequest): Promise<AcknowledgeIssueResponse> {
  const body = await callDaemon(`${issuePath(req.review, req.issue)}/acknowledge`, jsonPost(req));
  return AcknowledgeIssueResponseSchema.parse(body);
}

export async function focusIssue(req: FocusIssueRequest): Promise<FocusIssueResponse> {
  const body = await callDaemon(`${issuePath(req.review, req.issue)}/focus`, jsonPost(req));
  return FocusIssueResponseSchema.parse(body);
}

export async function postNote(req: PostNoteRequest): Promise<PostNoteResponse> {
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}/notes`, jsonPost(req));
  return PostNoteResponseSchema.parse(body);
}

export async function closeReview(req: CloseReviewRequest): Promise<CloseReviewResponse> {
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}/close`, jsonPost(req));
  return CloseReviewResponseSchema.parse(body);
}

export async function listReviews(): Promise<ListReviewsResponse> {
  return ListReviewsResponseSchema.parse(await callDaemon("/internal/reviews"));
}

export async function completeReview(req: CompleteReviewRequest): Promise<CompleteReviewResponse> {
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}/complete`, jsonPost(req));
  return CompleteReviewResponseSchema.parse(body);
}

export async function markReopened(req: MarkReopenedRequest): Promise<MarkReopenedResponse> {
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}/mark-reopened`, jsonPost(req));
  return MarkReopenedResponseSchema.parse(body);
}

export async function reopenReview(req: ReopenReviewRequest): Promise<ReopenReviewResponse> {
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}/reopen`, jsonPost(req));
  return ReopenReviewResponseSchema.parse(body);
}

export async function submitRevision(req: SubmitRevisionRequest): Promise<SubmitRevisionResponse> {
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}/revisions`, jsonPost(req));
  return SubmitRevisionResponseSchema.parse(body);
}

export async function waitForActivity(req: WaitForActivityRequest): Promise<WaitForActivityResponse> {
  const params = new URLSearchParams({ after: String(req.after) });
  if (req.timeout_seconds !== undefined) params.set("timeout_seconds", String(req.timeout_seconds));
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}/wait?${params.toString()}`);
  return WaitForActivityResponseSchema.parse(body);
}
