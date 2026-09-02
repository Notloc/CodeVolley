import { Fragment, useMemo, useState } from "react";
import { type LineKey, rowLineKey } from "../approvals.js";
import { buildCollapsedItems, buildPatchItems, type DiffItem, digGap, type Reveal } from "../diffItems.js";
import type { UnifiedRow } from "../diffRows.js";
import type { PatchParse } from "../patchRows.js";
import { FILE_STATUS_LETTER } from "../fileStatus.js";
import type { RevisionFile } from "../types.js";

// DOM id for a row, so the tab's "next unread" jump can scroll straight to it.
// Looked up with getElementById (an exact string match), never as a CSS
// selector, so paths containing dots and slashes are fine as-is.
export function rowDomId(path: string, index: number): string {
  return `ar:${path}:${index}`;
}

export function fileDomId(path: string): string {
  return `af:${path}`;
}

export interface FileProgress {
  total: number;
  done: number;
}

export function ApproveFile({
  file,
  rows,
  parsed,
  oldLines,
  approved,
  progress,
  selection,
  loading,
  onRowMouseDown,
  onRowMouseEnter,
  onSetApproved,
}: {
  file: RevisionFile;
  rows: UnifiedRow[];
  parsed: PatchParse | null;
  oldLines: number | null;
  approved: Set<LineKey>;
  progress: FileProgress;
  // Row-index range currently being highlighted, when it belongs to this file.
  selection: { from: number; to: number } | null;
  loading: boolean;
  onRowMouseDown: (path: string, index: number, shiftKey: boolean) => void;
  onRowMouseEnter: (path: string, index: number) => void;
  onSetApproved: (path: string, keys: LineKey[], approve: boolean) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [reveals, setReveals] = useState<Map<number, Reveal>>(new Map());

  const complete = progress.total > 0 && progress.done === progress.total;
  const pct = progress.total === 0 ? 0 : Math.round((progress.done / progress.total) * 100);

  // Unlike the Details tab there are no threads or composer here, so the only
  // rows that anchor visible context are the changed ones.
  const items: DiffItem[] = useMemo(() => {
    if (parsed) return buildPatchItems(rows.length, parsed, oldLines);
    return buildCollapsedItems(
      rows.length,
      rows.map((row) => row.kind !== "unchanged"),
      reveals,
    );
  }, [rows, parsed, oldLines, reveals]);

  const selRange =
    selection === null ? null : { lo: Math.min(selection.from, selection.to), hi: Math.max(selection.from, selection.to) };

  function toggleWholeFile() {
    const keys: LineKey[] = [];
    for (const row of rows) {
      const key = rowLineKey(row);
      if (key !== null) keys.push(key);
    }
    onSetApproved(file.path, keys, !complete);
  }

  function renderRow(i: number) {
    const row = rows[i];
    const key = rowLineKey(row);
    const isApproved = key !== null && approved.has(key);
    const isSelected = selRange !== null && i >= selRange.lo && i <= selRange.hi && key !== null;
    const cls = [
      "diff-row",
      `kind-${row.kind}`,
      key !== null ? "approvable" : "",
      isApproved ? "approved" : "",
      isSelected ? "selected" : "",
    ]
      .filter(Boolean)
      .join(" ");
    return (
      <div
        key={i}
        id={rowDomId(file.path, i)}
        className={cls}
        onMouseDown={(e) => {
          if (e.button !== 0 || key === null) return;
          e.preventDefault(); // don't start a native text selection while dragging a range
          onRowMouseDown(file.path, i, e.shiftKey);
        }}
        onMouseEnter={() => key !== null && onRowMouseEnter(file.path, i)}
      >
        <div className="approve-mark">{isApproved ? "✓" : ""}</div>
        <div className="line-no old">{row.oldLine ?? ""}</div>
        <div className="line-no new">{row.newLine ?? ""}</div>
        <div className="line-sign">{row.kind === "added" ? "+" : row.kind === "removed" ? "-" : ""}</div>
        <div className="line-text">
          <span>{row.text}</span>
        </div>
      </div>
    );
  }

  return (
    <section id={fileDomId(file.path)} className={`file-section approve-section${complete ? " complete" : ""}${collapsed ? " collapsed" : ""}`}>
      <div className="file-section-header" onClick={() => setCollapsed((c) => !c)}>
        <span className="collapse-caret">{collapsed ? "▸" : "▾"}</span>
        <span className={`status-letter letter-${file.status}`} title={file.status}>
          {FILE_STATUS_LETTER[file.status]}
        </span>
        <span className="file-section-path">{file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}</span>
        {file.status !== "binary" && (
          <>
            <span className="approve-count">
              {complete ? "✓ read" : `${progress.done}/${progress.total}`}
            </span>
            <span className="approve-bar" title={`${pct}% read`}>
              <span className="approve-bar-fill" style={{ width: `${pct}%` }} />
            </span>
            <button
              className="approve-file-btn"
              title={complete ? "Clear this file's ticks" : "Mark every changed line in this file as read"}
              onClick={(e) => {
                e.stopPropagation();
                toggleWholeFile();
              }}
            >
              {complete ? "Reset" : "Mark file read"}
            </button>
          </>
        )}
      </div>
      {!collapsed &&
        (file.status === "binary" ? (
          <div className="diff-file binary-file">Binary file changed — nothing to read through.</div>
        ) : loading ? (
          <div className="diff-file loading">Loading diff…</div>
        ) : (
          <div className="diff-file">
            <div className="diff-table approve-table">
              {items.map((item) =>
                item.kind === "row" ? (
                  <Fragment key={`r-${item.index}`}>{renderRow(item.index)}</Fragment>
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
                          onClick={(ev) => setReveals((prev) => digGap(prev, item.key, item.len, "top", ev.shiftKey))}
                        >
                          ↓ 10
                        </button>
                        <button
                          className="expander-btn"
                          title="Show 10 more lines (shift-click for all)"
                          onClick={(ev) => setReveals((prev) => digGap(prev, item.key, item.len, "bottom", ev.shiftKey))}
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
        ))}
    </section>
  );
}
