import { CURRENT_SCHEMA_VERSION } from "./storage-types.js";

// Brings a raw review file up to CURRENT_SCHEMA_VERSION before it's parsed.
// Each step takes version N to N+1, so a file several versions behind walks
// the whole chain. Steps work on plain JSON (the old shapes no longer have
// schemas) and must tolerate anything zod's old defaults would have filled
// in. A file newer than this build is passed through untouched and fails the
// schema parse, rather than being silently downgraded.

type Json = Record<string, any>;

const STEPS: Record<number, (review: Json) => Json> = {
  1: threadsToIssues,
  2: dropPraise,
};

export function migrateReview(raw: unknown): unknown {
  if (raw === null || typeof raw !== "object") return raw;
  let review = raw as Json;
  let version: number = review.schemaVersion ?? 1;
  while (version < CURRENT_SCHEMA_VERSION) {
    const step = STEPS[version];
    if (!step) throw new Error(`No migration from review schema version ${version}`);
    review = step(review);
    version += 1;
    review.schemaVersion = version;
  }
  return review;
}

// ---------------------------------------------------------------------------
// v1 → v2: comment threads become issues.
//   title             → summary
//   comments[0]       → detail (+ author/createdAt), removed from comments
//   anchor/current…   → locations[0]
//   closed status     → resolution, rebuilt from the event log
//   thread_* events   → issue_* events, payload `thread` → `issue`
// ---------------------------------------------------------------------------

export const MIGRATED_RESOLUTION_NOTE = "Closed before resolutions were recorded.";

const EVENT_RENAMES: Record<string, string> = {
  thread_created: "issue_created",
  thread_attention_cleared: "issue_attention_cleared",
  thread_focused: "issue_focused",
};

function threadsToIssues(review: Json): Json {
  const events: Json[] = review.events ?? [];
  const revisions: Json[] = review.revisions ?? [];

  // Latest revision captured at or before a timestamp — what "resolved in
  // revision N" meant at the time.
  const revisionAt = (at: string): number => {
    let n = revisions[0]?.number ?? 1;
    for (const r of revisions) if (r.capturedAt <= at) n = r.number;
    return n;
  };

  const issues = (review.threads ?? []).map((t: Json) => {
    const issue = threadToIssue(t);
    if (issue.status !== "open") {
      const closing = [...events]
        .reverse()
        .find((e) => e.type === "thread_status_changed" && e.payload?.thread === t.id && e.payload?.status === t.status);
      const at: string = closing?.createdAt ?? t.comments?.at(-1)?.createdAt ?? review.createdAt;
      // The reply sent alongside (or just before) the close usually says
      // what was done. Only comments after the detail count.
      const note = [...issue.comments].reverse().find((c: Json) => c.createdAt <= at);
      issue.resolution = {
        status: t.status,
        body: note?.body ?? MIGRATED_RESOLUTION_NOTE,
        author: closing?.actor ?? note?.author ?? "claude",
        revision: revisionAt(at),
        at,
      };
    }
    return issue;
  });

  const { threads: _threads, _threadSeq, ...rest } = review;
  return {
    ...rest,
    issues,
    events: events.map(migrateEvent),
    _issueSeq: _threadSeq ?? issues.length,
  };
}

function threadToIssue(t: Json): Json {
  const [first, ...comments] = t.comments ?? [];
  const anchor = t.anchor;
  return {
    id: t.id,
    severity: t.severity,
    status: t.status,
    summary: t.title,
    detail: first?.body ?? "",
    author: first?.author ?? "claude",
    createdAt: first?.createdAt ?? new Date(0).toISOString(),
    priority: null,
    locations: [
      {
        anchor,
        currentAnchor: t.currentAnchor ?? anchor,
        anchorState: t.anchorState ?? "current",
      },
    ],
    suggestion: t.suggestion ?? null,
    resolution: null,
    comments,
    awaitingClaude: t.awaitingClaude ?? false,
    claudeThinking: t.claudeThinking ?? false,
    _commentSeq: t._commentSeq ?? (t.comments ?? []).length,
  };
}

// Payloads are snapshots for the event log and wait_for_activity; they're
// reshaped just enough to read like new ones (issue key, summary not title).
function migrateEvent(e: Json): Json {
  let type: string = EVENT_RENAMES[e.type] ?? e.type;
  if (e.type === "thread_status_changed") type = e.payload?.status === "open" ? "issue_reopened" : "issue_resolved";

  const p: Json = { ...(e.payload ?? {}) };
  if (type === "issue_created") {
    return { ...e, type, payload: publicIssue(threadToIssue(p)) };
  }
  if ("thread" in p) {
    p.issue = typeof p.thread === "object" && p.thread !== null ? publicIssue(threadToIssue(p.thread)) : p.thread;
    delete p.thread;
  }
  if ("title" in p) {
    p.summary = p.title;
    delete p.title;
  }
  delete p.path;
  return { ...e, type, payload: p };
}

function publicIssue(issue: Json): Json {
  const { _commentSeq, ...rest } = issue;
  return rest;
}

// ---------------------------------------------------------------------------
// v2 → v3: the "praise" severity is gone. Existing praise issues become nits
// (kept rather than deleted, so their comments survive), including the issue
// snapshots inside event payloads.
// ---------------------------------------------------------------------------

function dePraise(issue: Json): Json {
  return issue?.severity === "praise" ? { ...issue, severity: "nit" } : issue;
}

function dropPraise(review: Json): Json {
  return {
    ...review,
    issues: (review.issues ?? []).map(dePraise),
    events: (review.events ?? []).map((e: Json) => {
      const p: Json = e.payload ?? {};
      if (p.severity === "praise") return { ...e, payload: dePraise(p) };
      if (typeof p.issue === "object" && p.issue !== null && p.issue.severity === "praise") {
        return { ...e, payload: { ...p, issue: dePraise(p.issue) } };
      }
      return e;
    }),
  };
}
