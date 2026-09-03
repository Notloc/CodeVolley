import {
  ApiErrorSchema,
  type CloseReviewRequest,
  type CloseReviewResponse,
  CloseReviewResponseSchema,
  type CreateReviewRequest,
  type CreateReviewResponse,
  CreateReviewResponseSchema,
  type CreateThreadRequest,
  type CreateThreadResponse,
  CreateThreadResponseSchema,
  type EditCommentRequest,
  type EditCommentResponse,
  EditCommentResponseSchema,
  type GetReviewRequest,
  type GetReviewResponse,
  GetReviewResponseSchema,
  type PostNoteRequest,
  type PostNoteResponse,
  PostNoteResponseSchema,
  type ReopenReviewRequest,
  type ReopenReviewResponse,
  ReopenReviewResponseSchema,
  type ReplyRequest,
  type ReplyResponse,
  ReplyResponseSchema,
  type AcknowledgeThreadRequest,
  type AcknowledgeThreadResponse,
  AcknowledgeThreadResponseSchema,
  type FocusThreadRequest,
  type FocusThreadResponse,
  FocusThreadResponseSchema,
  type SetStatusRequest,
  type SetStatusResponse,
  SetStatusResponseSchema,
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

export async function createThread(req: CreateThreadRequest): Promise<CreateThreadResponse> {
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}/threads`, jsonPost(req));
  return CreateThreadResponseSchema.parse(body);
}

export async function reply(req: ReplyRequest): Promise<ReplyResponse> {
  const body = await callDaemon(
    `/internal/reviews/${encodeURIComponent(req.review)}/threads/${encodeURIComponent(req.thread)}/replies`,
    jsonPost(req),
  );
  return ReplyResponseSchema.parse(body);
}

export async function editComment(req: EditCommentRequest): Promise<EditCommentResponse> {
  const body = await callDaemon(
    `/internal/reviews/${encodeURIComponent(req.review)}/threads/${encodeURIComponent(req.thread)}/comments/${encodeURIComponent(req.comment)}`,
    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) },
  );
  return EditCommentResponseSchema.parse(body);
}

export async function setStatus(req: SetStatusRequest): Promise<SetStatusResponse> {
  const body = await callDaemon(
    `/internal/reviews/${encodeURIComponent(req.review)}/threads/${encodeURIComponent(req.thread)}/status`,
    { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) },
  );
  return SetStatusResponseSchema.parse(body);
}

export async function acknowledgeThread(req: AcknowledgeThreadRequest): Promise<AcknowledgeThreadResponse> {
  const body = await callDaemon(
    `/internal/reviews/${encodeURIComponent(req.review)}/threads/${encodeURIComponent(req.thread)}/acknowledge`,
    jsonPost(req),
  );
  return AcknowledgeThreadResponseSchema.parse(body);
}

export async function focusThread(req: FocusThreadRequest): Promise<FocusThreadResponse> {
  const body = await callDaemon(
    `/internal/reviews/${encodeURIComponent(req.review)}/threads/${encodeURIComponent(req.thread)}/focus`,
    jsonPost(req),
  );
  return FocusThreadResponseSchema.parse(body);
}

export async function postNote(req: PostNoteRequest): Promise<PostNoteResponse> {
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}/notes`, jsonPost(req));
  return PostNoteResponseSchema.parse(body);
}

export async function closeReview(req: CloseReviewRequest): Promise<CloseReviewResponse> {
  const body = await callDaemon(`/internal/reviews/${encodeURIComponent(req.review)}/close`, jsonPost(req));
  return CloseReviewResponseSchema.parse(body);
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
