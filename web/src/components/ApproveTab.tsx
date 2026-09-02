import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../api.js";
import {
  approvedIn,
  changedLineKeys,
  contentKeyFor,
  type LineKey,
  loadApprovals,
  type ReviewApprovals,
  rowLineKey,
  saveApprovals,
  withApproved,
} from "../approvals.js";
import { rowsForContent } from "../diffItems.js";
import type { UnifiedRow } from "../diffRows.js";
import type { PatchParse } from "../patchRows.js";
import { orderedFiles } from "../fileTree.js";
import type { FileGroup } from "../sections.js";
import type { FileContent, RevisionFile } from "../types.js";
import { ApproveFile, fileDomId, rowDomId } from "./ApproveFile.js";
import { LazyMount } from "./LazyMount.js";

// How many file-content fetches to keep in flight while priming the tab.
const FETCH_CONCURRENCY = 6;

// Only *text entry* should swallow the tab's single-key shortcuts. Checkboxes
// and buttons must not: focus stays on a control after you click it, so
// treating every INPUT as text entry would silently kill `n` the moment you
// used the "Next unread" button that advertises it.
function isTextEntry(el: HTMLElement | null): boolean {
  if (!el) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA") return true;
  if (el.tagName !== "INPUT") return false;
  const type = (el as HTMLInputElement).type;
  return type !== "checkbox" && type !== "radio" && type !== "button" && type !== "submit";
}

interface FileRows {
  rows: UnifiedRow[];
  parsed: PatchParse | null;
  oldLines: number | null;
  changed: LineKey[];
}

const EMPTY_ROWS: FileRows = { rows: [], parsed: null, oldLines: null, changed: [] };

export function ApproveTab({
  reviewId,
  revisionNumber,
  groups,
  active,
}: {
  reviewId: string;
  revisionNumber: number;
  groups: FileGroup[];
  // Whether this tab is the visible one: gates the initial content prime and
  // the keyboard shortcuts, so the other tabs keep their key handling.
  active: boolean;
}) {
  const files = useMemo(() => groups.flatMap((g) => orderedFiles(g.files)), [groups]);
  const fileByPath = useMemo(() => new Map(files.map((f) => [f.path, f])), [files]);

  // ---- content ----------------------------------------------------------
  // Unlike the Details tab this needs *every* file's content up front, not
  // just what's on screen: the progress denominator and "next unread" both
  // depend on knowing each file's changed-line count. Fetched once per content
  // version, with bounded concurrency, and only after the tab is first opened
  // so an unused tab costs nothing.
  const [contents, setContents] = useState<Map<string, FileContent>>(new Map());
  const [pending, setPending] = useState(0);
  const [everActive, setEverActive] = useState(false);
  useEffect(() => {
    if (active) setEverActive(true);
  }, [active]);

  const textFiles = useMemo(() => files.filter((f) => f.status !== "binary"), [files]);
  // Refetch when a file's *content* changes, not merely when the revision
  // number bumps — same reasoning as DiffFile's contentKey.
  const contentSig = useMemo(
    () => textFiles.map((f) => `${f.path}@${contentKeyFor(f, revisionNumber)}`).join("|"),
    [textFiles, revisionNumber],
  );

  useEffect(() => {
    if (!everActive) return;
    let cancelled = false;
    const fetched = new Map<string, FileContent>();
    let cursor = 0;
    setPending(textFiles.length);

    const worker = async () => {
      for (;;) {
        const idx = cursor++;
        if (cancelled || idx >= textFiles.length) return;
        const file = textFiles[idx];
        try {
          const content = await api.getFileContent(reviewId, revisionNumber, file.path);
          if (cancelled) return;
          fetched.set(file.path, content);
          setContents(new Map(fetched)); // progressive: sections fill in as they land
        } catch {
          // Leave it unloaded — the section keeps its loading state rather than
          // claiming a file has zero lines to read.
        }
        if (!cancelled) setPending((n) => n - 1);
      }
    };

    void Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, textFiles.length) }, worker));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [everActive, reviewId, revisionNumber, contentSig]);

  const perFile = useMemo(() => {
    const map = new Map<string, FileRows>();
    for (const file of files) {
      const content = contents.get(file.path);
      if (!content) continue;
      const { rows, parsed } = rowsForContent(content);
      map.set(file.path, { rows, parsed, oldLines: content.oldLines ?? null, changed: changedLineKeys(rows) });
    }
    return map;
  }, [files, contents]);

  // ---- approvals --------------------------------------------------------
  const [approvals, setApprovals] = useState<ReviewApprovals>(() => loadApprovals(reviewId));
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return; // don't rewrite storage with what we just read from it
    }
    saveApprovals(reviewId, approvals);
  }, [reviewId, approvals]);

  const approvedFor = (path: string): Set<LineKey> => {
    const file = fileByPath.get(path);
    if (!file) return new Set();
    return approvedIn(approvals, path, contentKeyFor(file, revisionNumber));
  };

  function setApproved(path: string, keys: LineKey[], approve: boolean) {
    const file = fileByPath.get(path);
    if (!file) return;
    const contentKey = contentKeyFor(file, revisionNumber);
    setApprovals((prev) => {
      const set = approvedIn(prev, path, contentKey);
      for (const key of keys) {
        if (approve) set.add(key);
        else set.delete(key);
      }
      return withApproved(prev, path, contentKey, set);
    });
  }

  // Per-file done/total, counting only keys that exist in the current content
  // (so a stale tick from an older version never inflates the numerator).
  const progress = useMemo(() => {
    const map = new Map<string, { done: number; total: number }>();
    for (const file of files) {
      const data = perFile.get(file.path);
      if (!data) {
        map.set(file.path, { done: 0, total: 0 });
        continue;
      }
      const set = approvedIn(approvals, file.path, contentKeyFor(file, revisionNumber));
      let done = 0;
      for (const key of data.changed) if (set.has(key)) done++;
      map.set(file.path, { done, total: data.changed.length });
    }
    return map;
  }, [files, perFile, approvals, revisionNumber]);

  const totals = useMemo(() => {
    let done = 0;
    let total = 0;
    let filesDone = 0;
    let filesWithWork = 0;
    for (const file of files) {
      const p = progress.get(file.path);
      if (!p || p.total === 0) continue;
      done += p.done;
      total += p.total;
      filesWithWork++;
      if (p.done === p.total) filesDone++;
    }
    return { done, total, filesDone, filesWithWork };
  }, [files, progress]);

  // ---- selection --------------------------------------------------------
  const [selection, setSelection] = useState<{ path: string; from: number; to: number } | null>(null);
  const dragging = useRef(false);
  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, []);

  // Where "next unread" resumes from — moved by clicking a line as well as by
  // jumping, so `n` always continues from wherever you're actually working.
  const [cursor, setCursor] = useState<{ path: string; index: number } | null>(null);

  const onRowMouseDown = (path: string, index: number, shiftKey: boolean) => {
    // Row mousedown is preventDefault-ed (see ApproveFile) so it never moves
    // focus on its own — drop it explicitly instead.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== document.body) focused.blur();
    dragging.current = true;
    setCursor({ path, index });
    setSelection((prev) => (shiftKey && prev && prev.path === path ? { ...prev, to: index } : { path, from: index, to: index }));
  };

  const onRowMouseEnter = (path: string, index: number) => {
    if (!dragging.current) return;
    setSelection((prev) => (prev && prev.path === path ? { ...prev, to: index } : prev));
  };

  const selectedKeys = useMemo(() => {
    if (!selection) return [];
    const data = perFile.get(selection.path);
    if (!data) return [];
    const lo = Math.min(selection.from, selection.to);
    const hi = Math.min(Math.max(selection.from, selection.to), data.rows.length - 1);
    const keys: LineKey[] = [];
    for (let i = lo; i <= hi; i++) {
      const key = rowLineKey(data.rows[i]);
      if (key !== null) keys.push(key);
    }
    return keys;
  }, [selection, perFile]);

  const selectionApproved = useMemo(() => {
    if (!selection || selectedKeys.length === 0) return false;
    const set = approvedFor(selection.path);
    return selectedKeys.every((k) => set.has(k));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, selectedKeys, approvals, revisionNumber]);

  function applySelection() {
    if (!selection || selectedKeys.length === 0) return;
    setApproved(selection.path, selectedKeys, !selectionApproved);
    setSelection(null);
  }

  // ---- navigation -------------------------------------------------------
  // Scroll a row into view, re-snapping until it settles: sections above grow
  // from their lazy placeholders mid-scroll, so a single jump lands short.
  function scrollTo(path: string, index: number | null) {
    let lastTop = NaN;
    let stable = 0;
    const startedAt = Date.now();
    const settle = () => {
      const rowEl = index === null ? null : document.getElementById(rowDomId(path, index));
      const el = rowEl ?? document.getElementById(fileDomId(path));
      if (el) {
        const target = rowEl ? Math.round(window.innerHeight * 0.35) : 8;
        const top = Math.round(el.getBoundingClientRect().top);
        if (Math.abs(top - target) > 2) window.scrollBy(0, top - target);
        stable = top === lastTop ? stable + 1 : 0;
        lastTop = top;
      }
      if (stable < 3 && Date.now() - startedAt < 2500) setTimeout(settle, 60);
    };
    requestAnimationFrame(settle);
  }

  // First unread changed row strictly after the cursor, wrapping to the top.
  function findNextUnread(): { path: string; index: number } | null {
    const order = files.map((f) => f.path);
    const startFile = cursor ? Math.max(0, order.indexOf(cursor.path)) : 0;

    for (let step = 0; step <= order.length; step++) {
      const path = order[(startFile + step) % order.length];
      const data = perFile.get(path);
      if (!data) continue;
      const set = approvedFor(path);
      // On the file we started in (first pass only), skip past the cursor row.
      const from = step === 0 && cursor && cursor.path === path ? cursor.index + 1 : 0;
      for (let i = from; i < data.rows.length; i++) {
        const key = rowLineKey(data.rows[i]);
        if (key !== null && !set.has(key)) return { path, index: i };
      }
    }
    return null;
  }

  function jumpToNextUnread() {
    const next = findNextUnread();
    if (!next) return;
    setCursor(next);
    setSelection({ path: next.path, from: next.index, to: next.index });
    scrollTo(next.path, next.index);
  }

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (isTextEntry(target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") {
        setSelection(null);
      } else if (e.key === "a" || e.key === "Enter") {
        // Enter belongs to whichever control has focus, if any.
        if (e.key === "Enter" && target && (target.tagName === "BUTTON" || target.tagName === "INPUT")) return;
        if (selectedKeys.length > 0) {
          e.preventDefault();
          applySelection();
        }
      } else if (e.key === "n") {
        e.preventDefault();
        jumpToNextUnread();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, selectedKeys, selectionApproved, cursor, perFile, approvals]);

  // ---- render -----------------------------------------------------------
  const [hideDone, setHideDone] = useState(false);
  const pct = totals.total === 0 ? 0 : Math.round((totals.done / totals.total) * 100);
  const allDone = totals.total > 0 && totals.done === totals.total;

  if (!everActive) return <div className="loading">Opening read-through…</div>;

  return (
    <div className="approve-body">
      <div className="approve-sidebar">
        <div className="approve-sidebar-title">Read-through</div>
        {groups.map((group) => (
          <div key={group.name ?? "__all"} className="approve-group">
            {group.name && <div className="approve-group-name">{group.name}</div>}
            <ul className="approve-list">
              {orderedFiles(group.files).map((file) => {
                const p = progress.get(file.path) ?? { done: 0, total: 0 };
                const done = p.total > 0 && p.done === p.total;
                const nothing = file.status === "binary" || (perFile.has(file.path) && p.total === 0);
                return (
                  <li
                    key={file.path}
                    className={`approve-list-item${done ? " done" : ""}${nothing ? " inert" : ""}`}
                    onClick={() => scrollTo(file.path, null)}
                    title={file.path}
                  >
                    <span className="approve-tick">{done ? "✓" : nothing ? "·" : ""}</span>
                    <span className="approve-list-name">{file.path.slice(file.path.lastIndexOf("/") + 1)}</span>
                    {!nothing && (
                      <span className="approve-list-count">
                        {p.done}/{p.total}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      <div className="approve-main">
        <div className="approve-toolbar">
          <div className="approve-totals">
            <span className={`approve-headline${allDone ? " done" : ""}`}>
              {allDone ? "✓ All changed lines read" : `${totals.done} / ${totals.total} lines`}
            </span>
            <span className="approve-bar wide">
              <span className="approve-bar-fill" style={{ width: `${pct}%` }} />
            </span>
            <span className="approve-subtle">
              {totals.filesDone}/{totals.filesWithWork} files
              {pending > 0 && ` · loading ${pending}…`}
            </span>
          </div>
          <div className="approve-tools">
            <button onClick={jumpToNextUnread} disabled={allDone} title="Jump to the next unread line (n)">
              Next unread <kbd>n</kbd>
            </button>
            <label className="approve-toggle">
              <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} />
              Hide finished
            </label>
            <button
              className="approve-reset"
              disabled={totals.done === 0}
              onClick={() => {
                if (window.confirm("Clear every tick for this review?")) setApprovals({});
              }}
            >
              Reset
            </button>
          </div>
        </div>

        {files.length === 0 ? (
          <div className="empty">No files changed.</div>
        ) : (
          <div className="diff-stack">
            {groups.map((group) => {
              const shown = orderedFiles(group.files).filter((f) => {
                if (!hideDone) return true;
                const p = progress.get(f.path);
                return !(p && p.total > 0 && p.done === p.total);
              });
              if (shown.length === 0) return null;
              return (
                <div key={group.name ?? "__all"} className="stack-group">
                  {group.name && <div className="stack-section">{group.name}</div>}
                  {shown.map((file) => {
                    const data = perFile.get(file.path) ?? EMPTY_ROWS;
                    return (
                      <LazyMount key={file.path} minHeight={120}>
                        <ApproveFile
                          file={file}
                          rows={data.rows}
                          parsed={data.parsed}
                          oldLines={data.oldLines}
                          approved={approvedFor(file.path)}
                          progress={progress.get(file.path) ?? { done: 0, total: 0 }}
                          selection={selection && selection.path === file.path ? { from: selection.from, to: selection.to } : null}
                          loading={!perFile.has(file.path)}
                          onRowMouseDown={onRowMouseDown}
                          onRowMouseEnter={onRowMouseEnter}
                          onSetApproved={setApproved}
                        />
                      </LazyMount>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {selectedKeys.length > 0 && (
        <div className="approve-actionbar">
          <span className="approve-actionbar-count">
            {selectedKeys.length} {selectedKeys.length === 1 ? "line" : "lines"}
          </span>
          <button className="approve-primary" onClick={applySelection}>
            {selectionApproved ? "Clear" : "Mark read"} <kbd>a</kbd>
          </button>
          <button onClick={() => setSelection(null)}>
            Cancel <kbd>esc</kbd>
          </button>
        </div>
      )}
    </div>
  );
}
