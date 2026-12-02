import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type ReviewIndex,
  type ReviewIndexEntry,
  ReviewIndexSchema,
  type StoredReview,
  StoredReviewSchema,
} from "./storage-types.js";
import type { ReviewStats } from "../shared/internal-api.js";
import { migrateReview } from "./migrate.js";
import { notifyReviewActivity } from "./waiters.js";

// `storeDir` is the repository's store under ~/.codevolley — see
// shared/workspace.ts for how it is derived. Everything here is keyed on it;
// nothing in this module touches the checkout.

function reviewsDir(storeDir: string): string {
  return path.join(storeDir, "reviews");
}

function reviewFilePath(storeDir: string, id: string): string {
  return path.join(reviewsDir(storeDir), `${id}.json`);
}

function indexFilePath(storeDir: string): string {
  return path.join(storeDir, "index.json");
}

// Write-to-temp-then-rename: `rename` is atomic on a POSIX filesystem
// (macOS/Linux both qualify) as long as source and destination share a
// filesystem, which they do here since the temp file is a sibling.
async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${randomBytes(4).toString("hex")}`;
  await writeFile(tmpPath, JSON.stringify(data, null, 2), "utf8");
  await rename(tmpPath, filePath);
}

async function readJsonIfExists(filePath: string): Promise<unknown | null> {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

const HEADLINE_MAX = 240;

export function statsFor(review: StoredReview): ReviewStats {
  const issues = review.issues;
  const open = issues.filter((i) => i.status === "open");
  const openBySeverity: Record<string, number> = {};
  for (const i of open) openBySeverity[i.severity] = (openBySeverity[i.severity] ?? 0) + 1;

  const last = <T,>(xs: T[], pred: (x: T) => boolean) => [...xs].reverse().find(pred);
  const lastClose = review.status === "closed" ? last(review.events, (e) => e.type === "review_closed") : undefined;
  // Closed: the summary posted with the latest close, if it had one (a
  // summary-less close mustn't show an earlier close's summary). Open: the
  // latest progress note.
  const headlineNote =
    review.status === "closed"
      ? lastClose?.payload.summary
        ? last(review.notes, (n) => n.kind === "summary")
        : undefined
      : last(review.notes, (n) => n.kind === "progress");
  const body = headlineNote?.body.trim();

  return {
    updatedAt: review.events.at(-1)?.createdAt ?? review.createdAt,
    completedAt:
      review.status === "complete"
        ? (last(review.events, (e) => e.type === "review_completed")?.createdAt ?? null)
        : review.status === "reopened"
          ? (last(review.events, (e) => e.type === "review_marked_reopened")?.createdAt ?? null)
          : null,
    closedAt: review.status === "closed" ? (lastClose?.createdAt ?? review.events.at(-1)?.createdAt ?? review.createdAt) : null,
    revisions: review.revisions.length,
    files: review.revisions.at(-1)?.files.length ?? 0,
    issues: {
      total: issues.length,
      open: open.length,
      needsYou: open.filter((i) => !i.awaitingClaude).length,
      awaitingClaude: open.filter((i) => i.awaitingClaude).length,
      resolved: issues.filter((i) => i.status === "resolved").length,
      wontfix: issues.filter((i) => i.status === "wontfix").length,
    },
    openBySeverity,
    claudeThinking: open.some((i) => i.claudeThinking),
    headline: body ? (body.length > HEADLINE_MAX ? `${body.slice(0, HEADLINE_MAX - 1)}…` : body) : null,
  };
}

function indexEntryFor(review: StoredReview): ReviewIndexEntry {
  return {
    id: review.id,
    title: review.title,
    status: review.status,
    createdAt: review.createdAt,
    checkout: review.checkout,
    stats: statsFor(review),
  };
}

export async function readReview(storeDir: string, id: string): Promise<StoredReview | null> {
  const raw = await readJsonIfExists(reviewFilePath(storeDir, id));
  if (raw === null) return null;
  // Older files are upgraded in memory only; the next write persists the new
  // shape, so reviews nobody touches stay readable by an older build.
  return StoredReviewSchema.parse(migrateReview(raw));
}

export async function readIndex(storeDir: string): Promise<ReviewIndex> {
  const raw = await readJsonIfExists(indexFilePath(storeDir));
  if (raw === null) return [];
  return ReviewIndexSchema.parse(raw);
}

async function writeIndex(storeDir: string, index: ReviewIndex): Promise<void> {
  await atomicWriteJson(indexFilePath(storeDir), index);
}

// Persists the review and keeps its index entry in sync in the same call —
// every write goes through here so the two never drift apart.
export async function writeReview(storeDir: string, review: StoredReview): Promise<void> {
  await atomicWriteJson(reviewFilePath(storeDir, review.id), review);

  const index = await readIndex(storeDir);
  const entry = indexEntryFor(review);
  const existingIdx = index.findIndex((e) => e.id === review.id);
  if (existingIdx === -1) {
    index.push(entry);
  } else {
    index[existingIdx] = entry;
  }
  await writeIndex(storeDir, index);

  // Wakes any wait_for_activity long-polls on this review now that the new
  // state is durably on disk (not before — a waiter re-reads from disk).
  notifyReviewActivity(review.id);
}

// Tools accept id or title (design doc §1). Exact id match wins; falls back
// to an exact, case-insensitive title match. A title can match several
// reviews (each round of reviewing a branch gets a new one), so it resolves
// to the newest that isn't closed, else the newest closed one. Returns null
// if nothing hits — callers turn that into the structured "unknown review"
// error (§6), which needs the full index to list valid ids/titles.
export async function resolveReviewId(storeDir: string, idOrTitle: string): Promise<string | null> {
  const index = await readIndex(storeDir);
  const byId = index.find((e) => e.id === idOrTitle);
  if (byId) return byId.id;
  const byTitle = index
    .filter((e) => e.title.toLowerCase() === idOrTitle.toLowerCase())
    .sort((a, b) => Number(a.status === "closed") - Number(b.status === "closed") || b.createdAt.localeCompare(a.createdAt));
  return byTitle[0]?.id ?? null;
}

// Recovers from a stale/corrupt index.json (e.g. hand-edited or interrupted
// mid-write) by rebuilding it straight from the review files on disk.
export async function rebuildIndex(storeDir: string): Promise<ReviewIndex> {
  let files: string[];
  try {
    files = await readdir(reviewsDir(storeDir));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }

  const index: ReviewIndex = [];
  for (const file of files) {
    if (!file.endsWith(".json") || file.includes(".tmp-")) continue;
    const id = file.slice(0, -".json".length);
    const review = await readReview(storeDir, id);
    if (review) {
      index.push(indexEntryFor(review));
    }
  }
  await writeIndex(storeDir, index);
  return index;
}

// Earlier versions stored reviews inside the checkout at
// <checkout>/.codevolley/reviews. Moves them into the repository store,
// stamping each with the checkout it came from, and removes the emptied
// legacy directory. A review whose id already exists in the store is left in
// place and reported, never overwritten. Returns how many were moved.
export async function importLegacyStore(checkout: string, storeDir: string): Promise<number> {
  const legacyDir = path.join(checkout, ".codevolley");
  const legacyReviewsDir = path.join(legacyDir, "reviews");
  let files: string[];
  try {
    files = await readdir(legacyReviewsDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw err;
  }

  let moved = 0;
  for (const file of files) {
    if (!file.endsWith(".json") || file.includes(".tmp-")) continue;
    const legacyFile = path.join(legacyReviewsDir, file);
    const raw = await readJsonIfExists(legacyFile);
    if (raw === null) continue;
    const review = StoredReviewSchema.parse(migrateReview(raw));
    if (await readReview(storeDir, review.id)) {
      console.error(`codevolley: not importing ${legacyFile} — review ${review.id} already exists in ${storeDir}`);
      continue;
    }
    review.checkout ??= checkout;
    await atomicWriteJson(reviewFilePath(storeDir, review.id), review);
    await rm(legacyFile);
    moved++;
  }

  await rm(path.join(legacyDir, "index.json"), { force: true });
  await rmdir(legacyReviewsDir).catch(() => {
    // still holds files we declined to move; leave it for the user to sort out
  });
  if (moved > 0) await rebuildIndex(storeDir);
  return moved;
}
