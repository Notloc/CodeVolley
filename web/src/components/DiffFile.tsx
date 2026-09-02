import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import * as api from "../api.js";
import {
  buildCollapsedItems,
  buildPatchItems,
  type DiffItem,
  digGap,
  type Reveal,
  rowsForContent,
} from "../diffItems.js";
import type { UnifiedRow } from "../diffRows.js";
import type { FileContent, RevisionFile, Severity, Side, Thread } from "../types.js";
import { ThreadComposer } from "./ThreadComposer.js";
import { ThreadPanel } from "./ThreadPanel.js";

interface ActiveComposer {
  side: Side;
  line: number;
}

export function DiffFile({
  reviewId,
  revisionNumber,
  file,
  threads,
  claudeWorking,
  onChanged,
}: {
  reviewId: string;
  revisionNumber: number;
  file: RevisionFile;
  threads: Thread[];
  claudeWorking: boolean;
  onChanged: () => void;
}) {
  const [content, setContent] = useState<FileContent | null>(null);
  const [composer, setComposer] = useState<ActiveComposer | null>(null);
  // Keyed by a gap's first row index (stable for a given file's diff).
  const [reveals, setReveals] = useState<Map<number, Reveal>>(new Map());

  // Refetch keyed on the file's content hash, not the revision number: a
  // submit_revision bumps the revision for every file, but only files whose
  // content actually changed should refetch/re-diff (and lose their expander
  // and composer state). Falls back to the revision number for reviews
  // persisted before the daemon computed hashes.
  const contentKey = file.contentHash ?? `rev-${revisionNumber}`;
  const latestRevision = useRef(revisionNumber);
  latestRevision.current = revisionNumber;
  useEffect(() => {
    setContent(null);
    setComposer(null);
    setReveals(new Map());
    api.getFileContent(reviewId, latestRevision.current, file.path).then(setContent);
  }, [reviewId, file.path, contentKey]);

  // Diffing (or parsing the stored patch, for hunked large files) is the
  // expensive part of a render — memoize on the fetched content so live-review
  // refreshes (new comments etc.) don't re-diff every mounted file.
  const { rows, parsed } = useMemo(
    () => (content ? rowsForContent(content) : { rows: [] as UnifiedRow[], parsed: null }),
    [content],
  );

  function dig(key: number, len: number, side: "top" | "bottom", all: boolean) {
    setReveals((prev) => digGap(prev, key, len, side, all));
  }

  if (file.status === "binary") {
    return <div className="diff-file binary-file">Binary file changed — no diff available.</div>;
  }
  if (!content) return <div className="diff-file loading">Loading diff…</div>;

  // Only threads anchored (successfully, non-outdated) to the revision
  // currently on screen can be placed inline at a real line in `rows` —
  // anything else (outdated, or last matched against an older revision) is
  // surfaced by the file header's outdated badge + modal instead.
  const inlineThreads = threads.filter((t) => t.anchorState === "current" && t.currentAnchor.revision === revisionNumber);

  function threadsAt(row: UnifiedRow): Thread[] {
    return inlineThreads.filter(
      (t) =>
        (t.currentAnchor.side === "NEW" && row.newLine !== null && t.currentAnchor.line === row.newLine) ||
        (t.currentAnchor.side === "OLD" && row.oldLine !== null && t.currentAnchor.line === row.oldLine),
    );
  }

  async function submitThread(side: Side, line: number, input: { severity: Severity; title: string; body: string }) {
    await api.createThread(reviewId, { path: file.path, line, side, ...input });
    setComposer(null);
    onChanged();
  }

  function isComposerAt(row: UnifiedRow): boolean {
    return (
      !!composer &&
      ((composer.side === "NEW" && composer.line === row.newLine) || (composer.side === "OLD" && composer.line === row.oldLine))
    );
  }

  const items: DiffItem[] = parsed
    ? buildPatchItems(rows.length, parsed, content.oldLines ?? null)
    : buildCollapsedItems(
        rows.length,
        // A row "anchors" visible context if it's a change, carries a comment, or is
        // the open composer target — never collapse those or their surrounding lines.
        rows.map((row) => row.kind !== "unchanged" || threadsAt(row).length > 0 || isComposerAt(row)),
        reveals,
      );

  function renderRow(i: number) {
    const row = rows[i];
    const rowThreads = threadsAt(row);
    return (
      <Fragment key={i}>
        <div className={`diff-row kind-${row.kind}`}>
          <div className="line-no old" onClick={() => row.oldLine !== null && setComposer({ side: "OLD", line: row.oldLine })}>
            {row.oldLine ?? ""}
          </div>
          <div className="line-no new" onClick={() => row.newLine !== null && setComposer({ side: "NEW", line: row.newLine })}>
            {row.newLine ?? ""}
          </div>
          <div className="line-sign">{row.kind === "added" ? "+" : row.kind === "removed" ? "-" : ""}</div>
          <div className="line-text">
            <span>{row.text}</span>
          </div>
        </div>
        {isComposerAt(row) && composer && (
          <div className="full-row">
            <div className={`pinned composer-row-wrapper kind-${row.kind}`}>
              <ThreadComposer onCancel={() => setComposer(null)} onSubmit={(input) => submitThread(composer.side, composer.line, input)} />
            </div>
          </div>
        )}
        {rowThreads.map((t) => (
          // The id is the Overview tab's jump target for this thread.
          <div key={t.id} id={`thread-${t.id}`} className="full-row">
            <div className={`pinned thread-row kind-${row.kind}`}>
              <ThreadPanel reviewId={reviewId} thread={t} claudeWorking={claudeWorking} onChanged={onChanged} />
            </div>
          </div>
        ))}
      </Fragment>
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
                    onClick={(ev) => dig(item.key, item.len, "top", ev.shiftKey)}
                  >
                    ↓ 10
                  </button>
                  <button
                    className="expander-btn"
                    title="Show 10 more lines (shift-click for all)"
                    onClick={(ev) => dig(item.key, item.len, "bottom", ev.shiftKey)}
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
