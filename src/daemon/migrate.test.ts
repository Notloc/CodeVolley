import { describe, expect, it } from "vitest";
import { MIGRATED_RESOLUTION_NOTE, migrateReview } from "./migrate.js";
import { CURRENT_SCHEMA_VERSION, StoredReviewSchema } from "./storage-types.js";

const anchor = (line: number, revision = 1) => ({ revision, path: "src/a.ts", side: "NEW", line, endLine: null });
const comment = (id: string, author: string, body: string, createdAt: string) => ({ id, author, body, createdAt });

// A schema-v1 review as the daemon wrote it before issues existed: no
// schemaVersion, `threads`, `_threadSeq`, thread_* events.
function v1Review() {
  return {
    id: "rv-0001",
    title: "Hunks",
    status: "open",
    createdAt: "2026-01-01T00:00:00.000Z",
    url: "http://localhost:4877/review/rv-0001",
    revisions: [
      { number: 1, message: null, base: "abc", head: "WORKTREE", paths: [], capturedAt: "2026-01-01T00:00:00.000Z", files: [] },
      { number: 2, message: "fixes", base: "abc", head: "WORKTREE", paths: [], capturedAt: "2026-01-01T02:00:00.000Z", files: [] },
    ],
    threads: [
      {
        id: "t-1",
        severity: "issue",
        status: "open",
        title: "Trailing newline dropped",
        anchor: anchor(10),
        currentAnchor: anchor(12, 2),
        anchorState: "current",
        suggestion: null,
        comments: [
          comment("c-1", "claude", "applyHunks never re-appends the terminator.", "2026-01-01T00:10:00.000Z"),
          comment("c-2", "user", "Does this affect full files too?", "2026-01-01T00:20:00.000Z"),
        ],
        awaitingClaude: true,
        _commentSeq: 2,
      },
      {
        // Resolved by Claude replying with a status in the same call.
        id: "t-2",
        severity: "issue",
        status: "resolved",
        title: "Race on fetch",
        anchor: anchor(20),
        currentAnchor: anchor(20),
        anchorState: "outdated",
        suggestion: "guard()",
        comments: [
          comment("c-1", "claude", "Stale responses overwrite fresh ones.", "2026-01-01T00:11:00.000Z"),
          comment("c-2", "user", "Fix it", "2026-01-01T01:00:00.000Z"),
          comment("c-3", "claude", "Added a guard keyed on (revision, path).", "2026-01-01T03:00:00.000Z"),
        ],
        _commentSeq: 3,
      },
      {
        // Marked won't-fix by the user with no comment at all.
        id: "t-3",
        severity: "nit",
        status: "wontfix",
        title: "Rename hunkify",
        anchor: anchor(30),
        currentAnchor: anchor(30),
        anchorState: "current",
        suggestion: null,
        comments: [comment("c-1", "claude", "Consider toHunks.", "2026-01-01T00:12:00.000Z")],
        _commentSeq: 1,
      },
    ],
    notes: [],
    events: [
      { seq: 1, createdAt: "2026-01-01T00:10:00.000Z", actor: "claude", type: "thread_created", payload: { id: "t-1", title: "Trailing newline dropped", comments: [] } },
      { seq: 2, createdAt: "2026-01-01T03:00:00.000Z", actor: "claude", type: "thread_status_changed", payload: { thread: "t-2", status: "resolved", path: "src/a.ts", title: "Race on fetch" } },
      { seq: 3, createdAt: "2026-01-01T03:30:00.000Z", actor: "user", type: "thread_status_changed", payload: { thread: "t-3", status: "wontfix", path: "src/a.ts", title: "Rename hunkify" } },
      { seq: 4, createdAt: "2026-01-01T03:40:00.000Z", actor: "user", type: "thread_focused", payload: { thread: "t-1", path: "src/a.ts", title: "Trailing newline dropped", unfocused: [] } },
    ],
    blobs: {},
    lastSeq: 4,
    _threadSeq: 3,
    _noteSeq: 0,
  };
}

const migrated = () => StoredReviewSchema.parse(migrateReview(v1Review()));

describe("migrateReview v1 → v2", () => {
  it("produces a valid current-version review", () => {
    const r = migrated();
    expect(r.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(r._issueSeq).toBe(3);
    expect(r.issues.map((i) => i.id)).toEqual(["t-1", "t-2", "t-3"]);
  });

  it("moves the title to summary and the first comment to detail", () => {
    const [open] = migrated().issues;
    expect(open.summary).toBe("Trailing newline dropped");
    expect(open.detail).toBe("applyHunks never re-appends the terminator.");
    expect(open.author).toBe("claude");
    expect(open.createdAt).toBe("2026-01-01T00:10:00.000Z");
    expect(open.comments.map((c) => c.id)).toEqual(["c-2"]);
    expect(open._commentSeq).toBe(2);
    expect(open.resolution).toBeNull();
    expect(open.priority).toBeNull();
    expect(open.awaitingClaude).toBe(true);
    expect(open.claudeThinking).toBe(false);
  });

  it("turns the anchor into a single location", () => {
    const [open, resolved] = migrated().issues;
    expect(open.locations).toEqual([{ anchor: anchor(10), currentAnchor: anchor(12, 2), anchorState: "current" }]);
    expect(resolved.locations[0].anchorState).toBe("outdated");
  });

  it("builds a resolution from the closing event and the comment that went with it", () => {
    const resolved = migrated().issues[1];
    expect(resolved.resolution).toEqual({
      status: "resolved",
      body: "Added a guard keyed on (revision, path).",
      author: "claude",
      revision: 2,
      at: "2026-01-01T03:00:00.000Z",
    });
    expect(resolved.suggestion).toBe("guard()");
  });

  it("falls back to a placeholder note when a thread was closed without comment", () => {
    const wontfix = migrated().issues[2];
    expect(wontfix.resolution).toEqual({
      status: "wontfix",
      body: MIGRATED_RESOLUTION_NOTE,
      author: "user",
      revision: 2,
      at: "2026-01-01T03:30:00.000Z",
    });
  });

  it("renames thread events and their payload keys", () => {
    const events = migrated().events;
    expect(events.map((e) => e.type)).toEqual(["issue_created", "issue_resolved", "issue_resolved", "issue_focused"]);
    expect(events[1].payload).toEqual({ issue: "t-2", status: "resolved", summary: "Race on fetch" });
    expect(events[3].payload).toEqual({ issue: "t-1", summary: "Trailing newline dropped", unfocused: [] });
  });

  it("maps a reopen to issue_reopened", () => {
    const raw = v1Review();
    raw.events.push({ seq: 5, createdAt: "2026-01-01T04:00:00.000Z", actor: "user", type: "thread_status_changed", payload: { thread: "t-3", status: "open", path: "src/a.ts", title: "Rename hunkify" } });
    const r = StoredReviewSchema.parse(migrateReview(raw));
    expect(r.events[4].type).toBe("issue_reopened");
  });

  it("leaves a current-version review untouched", () => {
    const once = migrateReview(v1Review());
    expect(migrateReview(structuredClone(once))).toEqual(once);
  });
});

describe("migrateReview v2 → v3", () => {
  it("turns praise issues (and their event snapshots) into nits", () => {
    const v2 = migrateReview(v1Review()) as any;
    v2.schemaVersion = 2;
    v2.issues[0].severity = "praise";
    v2.events[0].payload.severity = "praise";
    v2.events.push({ seq: 9, createdAt: "2026-01-01T05:00:00.000Z", actor: "claude", type: "issue_focused", payload: { issue: { ...v2.issues[0] } } });
    const r = StoredReviewSchema.parse(migrateReview(v2));
    expect(r.schemaVersion).toBe(3);
    expect(r.issues[0].severity).toBe("nit");
    expect(r.events[0].payload.severity).toBe("nit");
    expect((r.events.at(-1)!.payload.issue as any).severity).toBe("nit");
  });
});
