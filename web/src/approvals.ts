import type { UnifiedRow } from "./diffRows.js";
import type { RevisionFile, Side } from "./types.js";

// Read-through progress: which changed lines the reviewer has checked off.
//
// Deliberately client-only (localStorage, per browser origin). Nothing here
// touches the daemon, so no event is appended and no MCP tool can observe it —
// the agent cannot see your reading progress, by construction. Everything the
// rest of the app needs goes through this module, so swapping the backing
// store for a daemon endpoint later is a change to this file alone.

// "N:42" / "O:17" — side + 1-indexed line, mirroring how threads anchor.
export type LineKey = string;

export function lineKey(side: Side, line: number): LineKey {
  return `${side === "NEW" ? "N" : "O"}:${line}`;
}

// contentKey -> approved line keys.
export type FileApprovals = Record<string, LineKey[]>;
// path -> per-content-version approvals.
export type ReviewApprovals = Record<string, FileApprovals>;

// A file's check-offs are keyed by its content fingerprint, not the revision
// number: submit_revision bumps the revision for *every* file, but only files
// whose content actually changed should lose their progress. `contentHash` is
// already exactly this ("stable across revisions when the file didn't change"
// — see RevisionFileSchema), so an untouched file keeps its ticks across a
// revision for free, and a rewritten one correctly asks to be re-read. Older
// reviews have no hash; they fall back to per-revision keys.
export function contentKeyFor(file: RevisionFile, revisionNumber: number): string {
  return file.contentHash ?? `rev-${revisionNumber}`;
}

const storageKey = (reviewId: string) => `codevolley:approvals:${reviewId}`;

export function loadApprovals(reviewId: string): ReviewApprovals {
  try {
    const raw = window.localStorage.getItem(storageKey(reviewId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as ReviewApprovals) : {};
  } catch {
    return {}; // private mode, disabled storage, or hand-mangled JSON — start clean
  }
}

export function saveApprovals(reviewId: string, data: ReviewApprovals): void {
  try {
    window.localStorage.setItem(storageKey(reviewId), JSON.stringify(data));
  } catch {
    // Storage unavailable or full: progress stays in memory for this session.
  }
}

export function approvedIn(data: ReviewApprovals, path: string, contentKey: string): Set<LineKey> {
  return new Set(data[path]?.[contentKey] ?? []);
}

// Returns a new store with `path`/`contentKey`'s set replaced. Other content
// keys for the same file are left in place, so reverting a file to a version
// you'd already read restores those ticks rather than losing them.
export function withApproved(
  data: ReviewApprovals,
  path: string,
  contentKey: string,
  keys: Set<LineKey>,
): ReviewApprovals {
  const forFile: FileApprovals = { ...(data[path] ?? {}) };
  if (keys.size === 0) delete forFile[contentKey];
  else forFile[contentKey] = [...keys];

  const next = { ...data };
  if (Object.keys(forFile).length === 0) delete next[path];
  else next[path] = forFile;
  return next;
}

// The approvable unit is a *changed* line. Unchanged context is readable but
// never checkable — counting it would drown the denominator (a three-line edit
// in a two-thousand-line file would read as 0.15% reviewed) and it isn't what
// you're signing off on anyway.
export function rowLineKey(row: UnifiedRow): LineKey | null {
  if (row.kind === "added" && row.newLine !== null) return lineKey("NEW", row.newLine);
  if (row.kind === "removed" && row.oldLine !== null) return lineKey("OLD", row.oldLine);
  return null;
}

// Every approvable key in a file, in row order.
export function changedLineKeys(rows: UnifiedRow[]): LineKey[] {
  const keys: LineKey[] = [];
  for (const row of rows) {
    const key = rowLineKey(row);
    if (key !== null) keys.push(key);
  }
  return keys;
}
