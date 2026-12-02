import { useState } from "react";
import * as api from "../api.js";
import { IssueRefText } from "./Markdown.js";
import type { Note, ReviewStatus } from "../types.js";

export function ReviewActions({
  reviewId,
  status,
  notes,
  listening,
  onChanged,
}: {
  reviewId: string;
  status: ReviewStatus;
  notes: Note[];
  listening: boolean | null;
  onChanged: () => void;
}) {
  const [noteBody, setNoteBody] = useState("");
  const [summary, setSummary] = useState("");
  const [showClose, setShowClose] = useState(false);
  const [busy, setBusy] = useState(false);

  const latestProgress = [...notes].reverse().find((n) => n.kind === "progress");

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  return (
    <div className="review-actions">
      <div className="presence-line">
        {latestProgress && (
          <span className="progress-text">
            <IssueRefText>{latestProgress.body}</IssueRefText>
          </span>
        )}
        {status !== "closed" && listening !== null && (
          <span className={`presence-indicator ${listening ? "listening" : "working"}`}>
            {listening ? "Claude is listening" : "Claude is working"}
          </span>
        )}
      </div>

      {status !== "closed" && (
        <>
          <div className="note-composer">
            <textarea placeholder="Note to Claude (steering directive)…" value={noteBody} onChange={(e) => setNoteBody(e.target.value)} rows={2} />
            <div className="composer-actions">
              <button
                disabled={busy || noteBody.trim().length === 0}
                onClick={() =>
                  run(async () => {
                    await api.postNote(reviewId, "note", noteBody.trim());
                    setNoteBody("");
                  })
                }
              >
                Post note
              </button>
              {status === "open" && (
                <>
                  <button disabled={busy} onClick={() => run(() => api.markDone(reviewId))}>
                    Done for now
                  </button>
                  <button
                    disabled={busy}
                    title="Reviewing is done; the changes are ready to land on the real branch"
                    onClick={() => run(() => api.completeReview(reviewId))}
                  >
                    Mark complete
                  </button>
                  <button
                    disabled={busy}
                    title="Reviewing is done, but the changes need more work before another round"
                    onClick={() => run(() => api.markReopened(reviewId))}
                  >
                    Mark reopened
                  </button>
                </>
              )}
              {(status === "complete" || status === "reopened") && (
                <button disabled={busy} title="Go back to reviewing" onClick={() => run(() => api.reopenReview(reviewId))}>
                  Back to review
                </button>
              )}
              <button disabled={busy} onClick={() => setShowClose((s) => !s)}>
                Close review
              </button>
            </div>
          </div>

          {showClose && (
            <div className="close-composer">
              <textarea placeholder="Closing summary (optional)…" value={summary} onChange={(e) => setSummary(e.target.value)} rows={2} />
              <div className="composer-actions">
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await api.closeReview(reviewId, summary.trim() || undefined);
                      setShowClose(false);
                    })
                  }
                >
                  Confirm close
                </button>
                <button onClick={() => setShowClose(false)}>Cancel</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
