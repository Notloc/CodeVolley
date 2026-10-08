import { useEffect, useState } from "react";
import { type Editor, editorUrl } from "../editor.js";
import { isOutdated, revisionFileFor } from "../issues.js";
import type { Issue, Review, Side } from "../types.js";
import { DiffFile } from "./DiffFile.js";
import { IssueBall } from "./IssueCard.js";
import { Markdown } from "./Markdown.js";

// Slides in from the right with the diff around one of an issue's locations,
// so the list stays in view. Non-modal: the list keeps working beside it, and
// opening another location just swaps the content.
export function DiffDrawer({
  review,
  issue,
  locationIndex,
  root,
  editor,
  onSelectLocation,
  onLineClick,
  onClose,
}: {
  review: Review;
  issue: Issue | null;
  locationIndex: number;
  root: string | null;
  editor: Editor;
  onSelectLocation: (index: number) => void;
  onLineClick: (path: string, side: Side, line: number) => void;
  onClose: () => void;
}) {
  const [wholeFile, setWholeFile] = useState(false);
  const open = issue !== null;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target as HTMLElement).matches("textarea, input, select")) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const loc = issue?.locations[locationIndex] ?? issue?.locations[0];
  const source = loc ? revisionFileFor(review, loc) : null;
  const latest = review.revisions[review.revisions.length - 1].number;

  return (
    <aside className={`drawer${open ? " show" : ""}`} aria-label="Diff" aria-hidden={!open}>
      {issue && loc && (
        <>
          <div className="d-head">
            <IssueBall issue={issue} small />
            <div className="d-titles">
              <div className="d-title">
                <Markdown>{issue.summary}</Markdown>
              </div>
              <div className="d-path">
                {loc.currentAnchor.path}, line {loc.currentAnchor.line}
                {loc.currentAnchor.revision !== latest && ` in revision ${loc.currentAnchor.revision}`}
                {isOutdated(loc) && " (can't be found in later revisions)"}
              </div>
            </div>
            <button className="d-close" aria-label="Close diff" onClick={onClose}>
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <path d="M2 2l10 10M12 2L2 12" />
              </svg>
            </button>
          </div>
          <div className="d-bar">
            {issue.locations.length > 1 && (
              <div className="d-locs">
                {issue.locations.map((l, k) => (
                  <button key={k} className={k === locationIndex ? "on" : ""} onClick={() => onSelectLocation(k)}>
                    {l.currentAnchor.path.split("/").pop()}:{l.currentAnchor.line}
                  </button>
                ))}
              </div>
            )}
            <span className="spacer" />
            <div className="seg">
              <button className={wholeFile ? "" : "on"} onClick={() => setWholeFile(false)}>
                Changes
              </button>
              <button className={wholeFile ? "on" : ""} onClick={() => setWholeFile(true)}>
                Whole file
              </button>
            </div>
            {root && (
              <a className="btn" href={editorUrl(editor, root, loc.currentAnchor)}>
                Open in editor
              </a>
            )}
          </div>
          <div className="d-body">
            {source ? (
              <DiffFile
                key={`${source.revision}:${source.file.path}`}
                reviewId={review.id}
                revisionNumber={source.revision}
                file={source.file}
                highlight={{ side: loc.currentAnchor.side, line: loc.currentAnchor.line, endLine: loc.currentAnchor.endLine }}
                expandAll={wholeFile}
                onLineClick={
                  source.revision === latest ? (side, line) => onLineClick(source.file.path, side, line) : undefined
                }
              />
            ) : (
              <div className="empty d-empty">This file isn't in revision {loc.currentAnchor.revision}.</div>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
