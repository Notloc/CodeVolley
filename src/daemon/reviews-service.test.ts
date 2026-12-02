import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readReview } from "./persistence.js";
import {
  addComment,
  closeReview,
  completeReview,
  createIssue,
  createReview,
  editResolution,
  focusIssue,
  listReviews,
  markReopened,
  orderIssues,
  reopenIssue,
  reopenReview,
  resolveIssue,
  submitRevision,
} from "./reviews-service.js";

const exec = promisify(execFile);

let tmp: string;
let checkout: string;
let storeDir: string;
let review: string;

const git = (...args: string[]) =>
  exec("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd: checkout });
const write = (file: string, lines: string[]) => writeFile(path.join(checkout, file), lines.join("\n") + "\n");
const stored = async () => (await readReview(storeDir, review))!;
const issueOf = async (id: string) => (await stored()).issues.find((i) => i.id === id)!;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "codevolley-service-"));
  checkout = path.join(tmp, "checkout");
  storeDir = path.join(tmp, "store");
  await exec("mkdir", [checkout]);
  await git("init", "-q");
  await write("a.ts", ["const alpha = 0;"]);
  await write("b.ts", ["export {};"]);
  await git("add", ".");
  await git("commit", "-q", "-m", "base");
  await write("a.ts", ["const alpha = 1;", "const beta = 2;", "const gamma = 3;"]);
  await write("b.ts", ["export const delta = 4;", "export const epsilon = 5;"]);
  ({ id: review } = await createReview(storeDir, { title: "Test", base: "HEAD", head: "WORKTREE" }, checkout, 4877));
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const twoPlaces = () =>
  createIssue(
    storeDir,
    {
      review,
      severity: "issue",
      summary: "Constants should be enums",
      detail: "Both files hand-roll constants.",
      locations: [
        { path: "a.ts", line: 2 },
        { path: "b.ts", line: 1 },
      ],
    },
    "claude",
  );

describe("createIssue", () => {
  it("anchors every location to the latest revision", async () => {
    const { issue } = await twoPlaces();
    const i = await issueOf(issue);
    expect(i.locations.map((l) => [l.anchor.path, l.anchor.line, l.anchorState])).toEqual([
      ["a.ts", 2, "current"],
      ["b.ts", 1, "current"],
    ]);
    expect(i).toMatchObject({ status: "open", author: "claude", priority: null, resolution: null, awaitingClaude: false });
  });

  it("rejects the whole issue when any location is out of range", async () => {
    await expect(
      createIssue(
        storeDir,
        { review, severity: "nit", summary: "x", detail: "", locations: [{ path: "a.ts", line: 1 }, { path: "b.ts", line: 99 }] },
        "claude",
      ),
    ).rejects.toThrow(/out of range/);
    expect((await stored()).issues).toHaveLength(0);
  });

  it("marks a user-filed issue as awaiting Claude", async () => {
    const { issue } = await createIssue(
      storeDir,
      { review, severity: "question", summary: "Why?", detail: "", locations: [{ path: "a.ts", line: 1 }] },
      "user",
    );
    expect((await issueOf(issue)).awaitingClaude).toBe(true);
  });
});

describe("resolve / reopen", () => {
  it("records who resolved it, in which revision, and clears attention", async () => {
    const { issue } = await twoPlaces();
    await addComment(storeDir, { review, issue, body: "Fix it" }, "user");
    await focusIssue(storeDir, { review, issue }, "claude");

    const { resolution } = await resolveIssue(storeDir, { review, issue, status: "resolved", resolution: "Switched to enums." }, "claude");
    expect(resolution).toMatchObject({ status: "resolved", body: "Switched to enums.", author: "claude", revision: 1 });

    const i = await issueOf(issue);
    expect(i).toMatchObject({ status: "resolved", awaitingClaude: false, claudeThinking: false });
    expect((await stored()).events.at(-1)).toMatchObject({ type: "issue_resolved", payload: { issue, status: "resolved" } });
  });

  it("clears the resolution on reopen and asks for Claude when the user reopens", async () => {
    const { issue } = await twoPlaces();
    await resolveIssue(storeDir, { review, issue, status: "wontfix", resolution: "Intentional." }, "user");
    await reopenIssue(storeDir, { review, issue }, "user");
    expect(await issueOf(issue)).toMatchObject({ status: "open", resolution: null, awaitingClaude: true });
  });

  it("refuses to reopen an open issue or edit an open issue's resolution", async () => {
    const { issue } = await twoPlaces();
    await expect(reopenIssue(storeDir, { review, issue }, "user")).rejects.toThrow(/already open/);
    await expect(editResolution(storeDir, { review, issue, body: "x" }, "user")).rejects.toThrow(/is open/);
  });

  it("lets the note be edited, crediting the editor", async () => {
    const { issue } = await twoPlaces();
    await resolveIssue(storeDir, { review, issue, status: "resolved", resolution: "Done." }, "claude");
    await editResolution(storeDir, { review, issue, body: "Switched both files to enums." }, "user");
    expect((await issueOf(issue)).resolution).toMatchObject({ body: "Switched both files to enums.", author: "user", status: "resolved" });
  });
});

describe("orderIssues", () => {
  it("ranks listed issues first and keeps the rest in order", async () => {
    const ids: string[] = [];
    for (const summary of ["one", "two", "three"]) {
      const { issue } = await createIssue(storeDir, { review, severity: "nit", summary, detail: "", locations: [{ path: "a.ts", line: 1 }] }, "claude");
      ids.push(issue);
    }
    const { order } = await orderIssues(storeDir, { review, issues: [ids[2]] }, "claude");
    expect(order).toEqual([ids[2], ids[0], ids[1]]);
    expect((await stored()).issues.map((i) => [i.id, i.priority])).toEqual([
      [ids[0], 2],
      [ids[1], 3],
      [ids[2], 1],
    ]);
  });

  it("rejects duplicates and unknown ids", async () => {
    const { issue } = await twoPlaces();
    await expect(orderIssues(storeDir, { review, issues: [issue, issue] }, "claude")).rejects.toThrow(/more than once/);
    await expect(orderIssues(storeDir, { review, issues: ["t-99"] }, "claude")).rejects.toThrow(/Unknown issue/);
  });
});

describe("submitRevision re-anchoring", () => {
  it("tracks each location separately and reports an issue outdated only when all of them are", async () => {
    const { issue } = await twoPlaces();

    // Drop the line a.ts:2 pointed at, and shift b.ts's line down by one.
    await write("a.ts", ["const alpha = 1;", "const gamma = 3;"]);
    await write("b.ts", ["// header", "export const delta = 4;", "export const epsilon = 5;"]);
    const first = await submitRevision(storeDir, { review, message: "partial" }, "claude", checkout);
    expect(first.outdated).toEqual([]);
    expect(first.reanchored).toEqual([{ issue, path: "b.ts", line: 2 }]);
    expect((await issueOf(issue)).locations.map((l) => [l.anchorState, l.currentAnchor.revision, l.currentAnchor.line])).toEqual([
      ["outdated", 1, 2],
      ["current", 2, 2],
    ]);

    // Now the other location goes too: the issue becomes outdated, once.
    await write("b.ts", ["// header", "export const epsilon = 5;"]);
    const second = await submitRevision(storeDir, { review, message: "rest" }, "claude", checkout);
    expect(second.outdated).toEqual([issue]);

    await write("b.ts", ["// header", "export const epsilon = 6;"]);
    const third = await submitRevision(storeDir, { review, message: "unrelated" }, "claude", checkout);
    expect(third.outdated).toEqual([]);
  });
});

describe("closeReview / listReviews", () => {
  it("closes without a summary and posts no note", async () => {
    await closeReview(storeDir, { review }, "user");
    const r = await stored();
    expect(r.status).toBe("closed");
    expect(r.notes.filter((n) => n.kind === "summary")).toEqual([]);
    expect(r.events.at(-1)).toMatchObject({ type: "review_closed", actor: "user", payload: { summary: null } });
  });

  it("summarises issue state and close time in the listing", async () => {
    const { issue } = await twoPlaces();
    await createIssue(storeDir, { review, severity: "nit", summary: "x", detail: "", locations: [{ path: "a.ts", line: 1 }] }, "claude");
    await resolveIssue(storeDir, { review, issue, status: "resolved", resolution: "Done." }, "claude");
    await addComment(storeDir, { review, issue: "t-2", body: "Why?" }, "user");

    let [entry] = await listReviews(storeDir);
    expect(entry.stats).toMatchObject({
      closedAt: null,
      revisions: 1,
      files: 2,
      issues: { total: 2, open: 1, needsYou: 0, awaitingClaude: 1, resolved: 1, wontfix: 0 },
      openBySeverity: { nit: 1 },
    });

    await closeReview(storeDir, { review, summary: "Shipped." }, "claude");
    [entry] = await listReviews(storeDir);
    expect(entry.status).toBe("closed");
    expect(entry.stats?.closedAt).toBe((await stored()).events.at(-1)!.createdAt);
    expect(entry.stats?.headline).toBe("Shipped.");

    // A later summary-less close mustn't surface the earlier summary.
    await closeReview(storeDir, { review }, "user");
    [entry] = await listReviews(storeDir);
    expect(entry.stats?.headline).toBeNull();
  });
});

describe("completeReview", () => {
  it("moves open → complete → closed, recording completedAt", async () => {
    await completeReview(storeDir, { review }, "user");
    let [entry] = await listReviews(storeDir);
    expect(entry.status).toBe("complete");
    expect(entry.stats?.completedAt).toBe((await stored()).events.at(-1)!.createdAt);
    expect((await stored()).events.at(-1)).toMatchObject({ type: "review_completed", actor: "user" });

    // Re-completing is a no-op: no duplicate event.
    const seq = (await stored()).lastSeq;
    await completeReview(storeDir, { review }, "claude");
    expect((await stored()).lastSeq).toBe(seq);

    await closeReview(storeDir, { review }, "claude");
    [entry] = await listReviews(storeDir);
    expect(entry.status).toBe("closed");
    expect(entry.stats?.completedAt).toBeNull();
  });

  it("stays writable, and a new revision reopens it", async () => {
    await completeReview(storeDir, { review }, "user");
    await createIssue(storeDir, { review, severity: "nit", summary: "late", detail: "", locations: [{ path: "a.ts", line: 1 }] }, "user");
    await submitRevision(storeDir, { review, message: "more" }, "claude");
    expect((await stored()).status).toBe("open");
  });

  it("rejects completing a closed review until it is reopened", async () => {
    await closeReview(storeDir, { review }, "user");
    await expect(completeReview(storeDir, { review }, "user")).rejects.toThrow();
    await reopenReview(storeDir, { review }, "user");
    await completeReview(storeDir, { review }, "user");
    expect((await stored()).status).toBe("complete");
  });
});

describe("markReopened", () => {
  it("moves open → reopened → closed, recording when it was reopened", async () => {
    await markReopened(storeDir, { review }, "user");
    const [entry] = await listReviews(storeDir);
    expect(entry.status).toBe("reopened");
    expect(entry.stats?.completedAt).toBe((await stored()).events.at(-1)!.createdAt);
    expect((await stored()).events.at(-1)).toMatchObject({ type: "review_marked_reopened", actor: "user" });

    // Repeating is a no-op; switching verdict to complete is allowed.
    const seq = (await stored()).lastSeq;
    await markReopened(storeDir, { review }, "claude");
    expect((await stored()).lastSeq).toBe(seq);
    await completeReview(storeDir, { review }, "user");
    expect((await stored()).status).toBe("complete");
    await markReopened(storeDir, { review }, "user");

    await closeReview(storeDir, { review }, "claude");
    const [closed] = await listReviews(storeDir);
    expect(closed.status).toBe("closed");
    expect(closed.stats?.completedAt).toBeNull();
  });

  it("rejects a closed review until it is reopened", async () => {
    await closeReview(storeDir, { review }, "user");
    await expect(markReopened(storeDir, { review }, "user")).rejects.toThrow();
  });
});
