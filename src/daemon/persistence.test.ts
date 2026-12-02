import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importLegacyStore, readIndex, readReview, resolveReviewId, writeReview } from "./persistence.js";
import { CURRENT_SCHEMA_VERSION, type StoredReview } from "./storage-types.js";

let tmp: string;
let checkout: string;
let storeDir: string;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "codevolley-persistence-"));
  checkout = path.join(tmp, "checkout");
  storeDir = path.join(tmp, "store");
  await mkdir(checkout);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

function review(id: string, title: string, extra: Partial<StoredReview> = {}): StoredReview {
  return {
    id,
    title,
    status: "open",
    createdAt: "2026-01-01T00:00:00.000Z",
    url: `http://localhost:4877/review/${id}`,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    revisions: [],
    issues: [],
    notes: [],
    events: [],
    blobs: {},
    lastSeq: 0,
    _issueSeq: 0,
    _noteSeq: 0,
    ...extra,
  };
}

async function writeLegacy(reviews: StoredReview[]): Promise<void> {
  const dir = path.join(checkout, ".codevolley", "reviews");
  await mkdir(dir, { recursive: true });
  for (const r of reviews) await writeFile(path.join(dir, `${r.id}.json`), JSON.stringify(r));
  await writeFile(path.join(checkout, ".codevolley", "index.json"), "[]");
}

describe("writeReview / readIndex", () => {
  it("records the checkout in the index entry", async () => {
    await writeReview(storeDir, review("rv-0001", "one", { checkout }));
    expect(await readIndex(storeDir)).toMatchObject([
      { id: "rv-0001", title: "one", status: "open", createdAt: "2026-01-01T00:00:00.000Z", checkout },
    ]);
  });
});

describe("resolveReviewId", () => {
  it("resolves a shared title to the newest review that isn't closed, else the newest closed one", async () => {
    await writeReview(storeDir, review("rv-old", "ticket-1", { status: "closed", createdAt: "2026-01-01T00:00:00.000Z" }));
    await writeReview(storeDir, review("rv-mid", "ticket-1", { status: "open", createdAt: "2026-01-02T00:00:00.000Z" }));
    await writeReview(storeDir, review("rv-new", "Ticket-1", { status: "closed", createdAt: "2026-01-03T00:00:00.000Z" }));
    expect(await resolveReviewId(storeDir, "ticket-1")).toBe("rv-mid");

    await writeReview(storeDir, review("rv-mid", "ticket-1", { status: "closed", createdAt: "2026-01-02T00:00:00.000Z" }));
    expect(await resolveReviewId(storeDir, "ticket-1")).toBe("rv-new");

    expect(await resolveReviewId(storeDir, "rv-old")).toBe("rv-old");
    expect(await resolveReviewId(storeDir, "ticket-2")).toBeNull();
  });
});

describe("importLegacyStore", () => {
  it("is a no-op when the checkout has no legacy store", async () => {
    expect(await importLegacyStore(checkout, storeDir)).toBe(0);
    expect(await readIndex(storeDir)).toEqual([]);
  });

  it("moves legacy reviews into the store, stamps the checkout, rebuilds the index, and cleans up", async () => {
    await writeLegacy([review("rv-aaaa", "a"), review("rv-bbbb", "b", { checkout: "/elsewhere" })]);
    // an unrelated file in .codevolley/ (the per-repo config) must survive
    await writeFile(path.join(checkout, ".codevolley", "config.json"), "{}");

    expect(await importLegacyStore(checkout, storeDir)).toBe(2);

    expect((await readReview(storeDir, "rv-aaaa"))?.checkout).toBe(checkout);
    expect((await readReview(storeDir, "rv-bbbb"))?.checkout).toBe("/elsewhere");
    expect((await readIndex(storeDir)).map((e) => e.id).sort()).toEqual(["rv-aaaa", "rv-bbbb"]);

    expect(await readdir(path.join(checkout, ".codevolley"))).toEqual(["config.json"]);
    expect(await readFile(path.join(checkout, ".codevolley", "config.json"), "utf8")).toBe("{}");
  });

  it("never overwrites a review already in the store and leaves the clash behind", async () => {
    await writeReview(storeDir, review("rv-dupe", "already here"));
    await writeLegacy([review("rv-dupe", "legacy copy"), review("rv-new", "new")]);

    expect(await importLegacyStore(checkout, storeDir)).toBe(1);

    expect((await readReview(storeDir, "rv-dupe"))?.title).toBe("already here");
    expect(await readReview(storeDir, "rv-new")).not.toBeNull();
    expect(await readdir(path.join(checkout, ".codevolley", "reviews"))).toEqual(["rv-dupe.json"]);
  });
});
