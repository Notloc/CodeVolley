import { buildUnifiedRows, type UnifiedRow } from "./diffRows.js";
import { parsePatch, type PatchParse } from "./patchRows.js";
import type { FileContent } from "./types.js";

// Row/gap layout shared by the Details and Approve tabs. Both render the same
// unified rows with the same collapsing rules; only the interaction on top
// differs, so the layout maths lives here rather than in either component.

// Unchanged lines this close to an anchor (a change, a comment, an open
// composer) stay visible as context; longer runs collapse behind an expander.
export const CONTEXT = 3;
// How many hidden lines each expander click reveals (shift-click reveals all).
export const STEP = 10;

// How much of a collapsed gap has been revealed, from its top and its bottom.
export interface Reveal {
  top: number;
  bottom: number;
}

// Three item kinds: a rendered row; an expandable "gap" (full-content files,
// where the hidden lines are stored and can be dug into); and a static
// "staticgap" (hunked large files, where the skipped bulk was never stored so
// there's nothing to reveal).
export type DiffItem =
  | { kind: "row"; index: number }
  | { kind: "gap"; key: number; hidden: number; len: number }
  | { kind: "staticgap"; key: number; count: number };

// Large files arrive as a stored unified diff instead of full content — parse
// that into the same row shape rather than diffing (there's no full content to
// diff against).
export function rowsForContent(content: FileContent): { rows: UnifiedRow[]; parsed: PatchParse | null } {
  const parsed = content.patch != null ? parsePatch(content.patch) : null;
  if (parsed) return { rows: parsed.rows, parsed };
  return { rows: buildUnifiedRows(content.oldContent ?? "", content.newContent ?? ""), parsed: null };
}

// Hunked file: rows verbatim with the stored patch's fixed gaps, plus a
// trailing gap down to the file's real end.
export function buildPatchItems(rowCount: number, parsed: PatchParse, trueOldLines: number | null): DiffItem[] {
  const items: DiffItem[] = [];
  for (let i = 0; i < rowCount; i++) {
    const skipped = parsed.gaps.get(i);
    if (skipped) items.push({ kind: "staticgap", key: i, count: skipped });
    items.push({ kind: "row", index: i });
  }
  const tail = (trueOldLines ?? parsed.endOldLine) - parsed.endOldLine;
  if (tail > 0) items.push({ kind: "staticgap", key: rowCount, count: tail });
  return items;
}

// Full-content file: kept rows verbatim; each run of hidden rows shows
// whatever's been revealed from its top and bottom, with a gap control in
// between for the still-hidden middle. Runs of one line aren't worth hiding,
// so they render inline. `anchored[i]` marks rows that must stay visible along
// with CONTEXT lines either side.
export function buildCollapsedItems(
  rowCount: number,
  anchored: boolean[],
  reveals: Map<number, Reveal>,
): DiffItem[] {
  const keep = new Array<boolean>(rowCount);
  for (let i = 0; i < rowCount; i++) {
    keep[i] = false;
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(rowCount - 1, i + CONTEXT); j++) {
      if (anchored[j]) {
        keep[i] = true;
        break;
      }
    }
  }

  const items: DiffItem[] = [];
  for (let i = 0; i < rowCount; ) {
    if (keep[i]) {
      items.push({ kind: "row", index: i });
      i++;
      continue;
    }
    const start = i;
    while (i < rowCount && !keep[i]) i++;
    const end = i - 1;
    const len = end - start + 1;
    if (len <= 1) {
      for (let k = start; k <= end; k++) items.push({ kind: "row", index: k });
      continue;
    }
    const r = reveals.get(start) ?? { top: 0, bottom: 0 };
    const top = Math.min(r.top, len);
    const bottom = Math.min(r.bottom, len - top);
    const hidden = len - top - bottom;
    for (let k = start; k < start + top; k++) items.push({ kind: "row", index: k });
    if (hidden > 0) items.push({ kind: "gap", key: start, hidden, len });
    for (let k = end - bottom + 1; k <= end; k++) items.push({ kind: "row", index: k });
  }
  return items;
}

// Reveal more of a collapsed gap: STEP lines from one end, or the whole run.
export function digGap(
  reveals: Map<number, Reveal>,
  key: number,
  len: number,
  side: "top" | "bottom",
  all: boolean,
): Map<number, Reveal> {
  const next = new Map(reveals);
  const cur = reveals.get(key) ?? { top: 0, bottom: 0 };
  if (all) next.set(key, { top: len, bottom: 0 });
  else if (side === "top") next.set(key, { top: Math.min(cur.top + STEP, len - cur.bottom), bottom: cur.bottom });
  else next.set(key, { top: cur.top, bottom: Math.min(cur.bottom + STEP, len - cur.top) });
  return next;
}
