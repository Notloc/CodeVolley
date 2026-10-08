import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../api.js";
import { buildUnifiedRows, type UnifiedRow } from "../diffRows.js";
import { parsePatch } from "../patchRows.js";
import type { FileContent, RevisionFile, Side } from "../types.js";

// A line range to mark (an issue location shown in the diff drawer).
export interface DiffHighlight {
  side: Side;
  line: number;
  endLine: number | null;
}

// Unchanged lines this close to a change (or the highlight) stay visible as
// context; longer runs between them get collapsed behind an expander.
const CONTEXT = 3;
// How many hidden lines each expander click reveals (shift-click reveals all).
const STEP = 10;

// How much of a collapsed gap has been revealed, from its top and its bottom.
interface Reveal {
  top: number;
  bottom: number;
}

export function DiffFile({
  reviewId,
  revisionNumber,
  file,
  highlight,
  expandAll = false,
  onLineClick,
}: {
  reviewId: string;
  revisionNumber: number;
  file: RevisionFile;
  // Marked, kept out of collapsed gaps, and scrolled into view once loaded.
  highlight?: DiffHighlight;
  // Show every line instead of changes plus context.
  expandAll?: boolean;
  // Clicking a line number — used to file an issue at that line.
  onLineClick?: (side: Side, line: number) => void;
}) {
  const [content, setContent] = useState<FileContent | null>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  // Keyed by a gap's first row index (stable for a given file's diff).
  const [reveals, setReveals] = useState<Map<number, Reveal>>(new Map());

  // Refetch keyed on the file's content hash, not the revision number: a
  // submit_revision bumps the revision for every file, but only files whose
  // content actually changed should refetch/re-diff (and lose their expander
  // state). Falls back to the revision number for reviews
  // persisted before the daemon computed hashes.
  const contentKey = file.contentHash ?? `rev-${revisionNumber}`;
  const latestRevision = useRef(revisionNumber);
  latestRevision.current = revisionNumber;
  useEffect(() => {
    setContent(null);
    setReveals(new Map());
    api.getFileContent(reviewId, latestRevision.current, file.path).then(setContent);
  }, [reviewId, file.path, contentKey]);

  // Large files arrive as a stored unified diff instead of full content — parse
  // it into the same row shape rather than diffing (there's no full content to
  // diff). Its skipped-line gaps aren't expandable: the bulk was never stored.
  const parsed = useMemo(() => (content?.patch != null ? parsePatch(content.patch) : null), [content]);

  // Diffing is the expensive part of a render — memoize on the fetched
  // content so live-review refreshes (new comments etc.) don't re-diff
  // every mounted file.
  const rows = useMemo(() => {
    if (!content) return [];
    if (parsed) return parsed.rows;
    return buildUnifiedRows(content.oldContent ?? "", content.newContent ?? "");
  }, [content, parsed]);

  // Reveal more of a collapsed gap: `STEP` lines from one end, or (shift-click)
  // the whole thing. `len` is the gap's total hidden length.
  function digGap(key: number, len: number, side: "top" | "bottom", all: boolean) {
    setReveals((prev) => {
      const next = new Map(prev);
      const cur = prev.get(key) ?? { top: 0, bottom: 0 };
      if (all) {
        next.set(key, { top: len, bottom: 0 });
      } else if (side === "top") {
        next.set(key, { top: Math.min(cur.top + STEP, len - cur.bottom), bottom: cur.bottom });
      } else {
        next.set(key, { top: cur.top, bottom: Math.min(cur.bottom + STEP, len - cur.top) });
      }
      return next;
    });
  }

  // Bring the highlighted lines to the middle of the scroll area once the diff
  // is drawn (and again when the target or mode changes).
  useEffect(() => {
    highlightRef.current?.scrollIntoView({ block: "center" });
  }, [content, highlight?.side, highlight?.line, expandAll]);

  if (file.status === "binary") {
    return <div className="diff-file binary-file">Binary file changed — no diff available.</div>;
  }
  if (!content) return <div className="diff-file loading">Loading diff…</div>;

  function isHighlighted(row: UnifiedRow): boolean {
    if (!highlight) return false;
    const n = highlight.side === "NEW" ? row.newLine : row.oldLine;
    return n !== null && n >= highlight.line && n <= (highlight.endLine ?? highlight.line);
  }

  // Three item kinds: a rendered row; an expandable "gap" (full-content files,
  // where the hidden lines are stored and can be dug into); and a static
  // "staticgap" (hunked large files, where the skipped bulk was never stored so
  // there's nothing to reveal).
  type Item =
    | { kind: "row"; index: number }
    | { kind: "gap"; key: number; hidden: number; len: number }
    | { kind: "staticgap"; key: number; count: number };
  const items: Item[] = [];

  if (parsed) {
    // Hunked file: emit rows verbatim with the stored patch's fixed gaps, plus
    // a trailing gap down to the file's real end.
    for (let i = 0; i < rows.length; i++) {
      const skipped = parsed.gaps.get(i);
      if (skipped) items.push({ kind: "staticgap", key: i, count: skipped });
      items.push({ kind: "row", index: i });
    }
    const tail = (content.oldLines ?? parsed.endOldLine) - parsed.endOldLine;
    if (tail > 0) items.push({ kind: "staticgap", key: rows.length, count: tail });
  } else {
    // A row "anchors" visible context if it's a change or highlighted — never
    // collapse those or their surrounding lines.
    const anchored = rows.map((row) => expandAll || row.kind !== "unchanged" || isHighlighted(row));
    const keep = rows.map((_, i) => {
      for (let j = Math.max(0, i - CONTEXT); j <= Math.min(rows.length - 1, i + CONTEXT); j++) {
        if (anchored[j]) return true;
      }
      return false;
    });

    // Walk the rows into a render list: kept rows verbatim; each run of hidden
    // rows shows whatever's been revealed from its top and bottom, with a gap
    // control in between for the still-hidden middle. Runs of one line aren't
    // worth hiding, so they render inline.
    for (let i = 0; i < rows.length; ) {
      if (keep[i]) {
        items.push({ kind: "row", index: i });
        i++;
        continue;
      }
      const start = i;
      while (i < rows.length && !keep[i]) i++;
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
  }

  // The first highlighted row carries the scroll target.
  const firstHighlighted = rows.findIndex(isHighlighted);

  function renderRow(i: number) {
    const row = rows[i];
    const lineClick = (side: Side, line: number | null) => () => {
      if (onLineClick && line !== null) onLineClick(side, line);
    };
    return (
      <div
        key={i}
        ref={i === firstHighlighted ? highlightRef : undefined}
        className={`diff-row kind-${row.kind}${isHighlighted(row) ? " highlighted" : ""}`}
      >
        <div className={`line-no old${onLineClick ? " clickable" : ""}`} onClick={lineClick("OLD", row.oldLine)}>
          {row.oldLine ?? ""}
        </div>
        <div className={`line-no new${onLineClick ? " clickable" : ""}`} onClick={lineClick("NEW", row.newLine)}>
          {row.newLine ?? ""}
        </div>
        <div className="line-sign">{row.kind === "added" ? "+" : row.kind === "removed" ? "-" : ""}</div>
        <div className="line-text">
          <span>{row.text}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="diff-file">
      <div className="diff-table">
        {items.map((item) =>
          item.kind === "row" ? (
            renderRow(item.index)
          ) : item.kind === "staticgap" ? (
            <div key={`sgap-${item.key}`} className="full-row">
              <div className="pinned expander-row static-gap" title="Large file — only changed regions are stored">
                <span className="expander-label">
                  {item.count} unchanged {item.count === 1 ? "line" : "lines"} not shown
                </span>
              </div>
            </div>
          ) : (
            <div key={`gap-${item.key}`} className="full-row">
              <div className="pinned expander-row">
                <div className="expander-btns">
                  <button
                    className="expander-btn"
                    title="Show 10 more lines (shift-click for all)"
                    onClick={(ev) => digGap(item.key, item.len, "top", ev.shiftKey)}
                  >
                    ↓ 10
                  </button>
                  <button
                    className="expander-btn"
                    title="Show 10 more lines (shift-click for all)"
                    onClick={(ev) => digGap(item.key, item.len, "bottom", ev.shiftKey)}
                  >
                    ↑ 10
                  </button>
                </div>
                <span className="expander-label">
                  {item.hidden} unchanged {item.hidden === 1 ? "line" : "lines"}
                </span>
              </div>
            </div>
          ),
        )}
      </div>
    </div>
  );
}
