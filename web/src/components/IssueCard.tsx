import { useState } from "react";
import * as api from "../api.js";
import { type Editor, editorUrl } from "../editor.js";
import { isOutdated, isResolvable, issueNumber, type Turn, turnOf } from "../issues.js";
import type { Issue, Location, ResolutionStatus } from "../types.js";
import { Markdown } from "./Markdown.js";

// Posted as a comment when the user hits "Ask Claude to fix it" — a directive
// Claude picks up through wait_for_activity like any other comment.
const FIX_IT_DIRECTIVE =
  "**Fix it** — take the obvious action to resolve this issue: make the change, then resolve it with a note saying what you did.";

function timeAgo(iso: string): string {
  const mins = (Date.now() - Date.parse(iso)) / 60_000;
  if (mins < 1) return "just now";
  if (mins < 60) return `${Math.floor(mins)}m ago`;
  if (mins < 24 * 60) return `${Math.floor(mins / 60)}h ago`;
  return new Date(iso).toLocaleDateString();
}

// Strips Markdown to a one-line preview for the collapsed row.
function plain(md: string): string {
  return md.replace(/[`*_>#]/g, "").replace(/\s+/g, " ").trim();
}

export function IssueBall({ issue, small = false }: { issue: Issue; small?: boolean }) {
  return (
    <span className={`ball sev-${issue.severity}${small ? " small" : ""}`} aria-label={`Issue ${issueNumber(issue.id)}`}>
      {issue.status === "resolved" ? "✓" : issueNumber(issue.id)}
    </span>
  );
}

const TURN_LABEL: Record<Exclude<Turn, null>, string> = {
  working: "Claude is working",
  claude: "Waiting on Claude",
  you: "Needs you",
};

function TurnPill({ issue, claudeWorking }: { issue: Issue; claudeWorking: boolean }) {
  const turn = turnOf(issue, claudeWorking);
  if (!turn) return <span className="turn done">{issue.status === "wontfix" ? "Won't fix" : "Resolved"}</span>;
  return (
    <span className={`turn ${turn === "you" ? "you" : "claude"}${turn === "working" ? " working" : ""}`}>
      <i />
      {TURN_LABEL[turn]}
    </span>
  );
}

function OpenIcon() {
  return (
    <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 2H2.5a.5.5 0 0 0-.5.5v7a.5.5 0 0 0 .5.5h7a.5.5 0 0 0 .5-.5V7" />
      <path d="M7 2h3v3M10 2 5.5 6.5" />
    </svg>
  );
}

function LocationChip({
  loc,
  root,
  editor,
  onDiff,
}: {
  loc: Location;
  root: string | null;
  editor: Editor;
  onDiff: () => void;
}) {
  const a = loc.currentAnchor;
  const cut = a.path.lastIndexOf("/") + 1;
  const range = a.endLine !== null && a.endLine !== a.line ? `${a.line}–${a.endLine}` : `${a.line}`;
  const outdated = isOutdated(loc);
  const label = (
    <>
      <span className="dir">{a.path.slice(0, cut)}</span>
      {a.path.slice(cut)}
      <span className="ln">:{range}</span>
    </>
  );
  return (
    <span className={`loc${outdated ? " stale" : ""}`} onClick={(e) => e.stopPropagation()}>
      {root ? (
        <a
          href={editorUrl(editor, root, a)}
          title={
            outdated
              ? `This code can't be found after revision ${a.revision} — opens where it last was`
              : `Open ${a.path} at line ${a.line} in your editor`
          }
        >
          <span>{label}</span>
          <OpenIcon />
        </a>
      ) : (
        <span className="loc-text">{label}</span>
      )}
      <button title="Show the diff for this location" onClick={onDiff}>
        Diff
      </button>
    </span>
  );
}

function ResolutionPart({ issue, reviewId, onChanged }: { issue: Issue; reviewId: string; onChanged: () => void }) {
  // null = showing; "resolved"/"wontfix" = closing with a note; "edit" = rewriting the note.
  const [mode, setMode] = useState<ResolutionStatus | "edit" | null>(null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      setMode(null);
      setBody("");
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  if (mode) {
    const prompt = mode === "edit" ? "Edit the note." : mode === "wontfix" ? "Say why this won't be fixed." : "Say what was done.";
    const submit = () =>
      act(() =>
        mode === "edit"
          ? api.editResolution(reviewId, issue.id, body.trim())
          : api.resolveIssue(reviewId, issue.id, mode, body.trim()),
      );
    return (
      <div className="resolution empty">
        {prompt}
        <textarea
          rows={2}
          autoFocus
          value={body}
          placeholder={mode === "wontfix" ? "Intentional — it matches the docs" : "Fixed by guarding the fetch on (revision, path)"}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && body.trim()) submit();
          }}
        />
        <div className="acts">
          <button className={`btn${mode === "resolved" ? " primary" : ""}`} disabled={busy || !body.trim()} onClick={submit}>
            {mode === "edit" ? "Save note" : mode === "wontfix" ? "Mark won't fix" : "Resolve"}
          </button>
          <button className="btn" onClick={() => setMode(null)}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (issue.resolution) {
    const r = issue.resolution;
    const wf = r.status === "wontfix";
    return (
      <div className={`resolution filled${wf ? " wf" : ""}`}>
        <div className="by">
          <span>
            <b>{wf ? "Won't fix" : "Resolved"}</b> by {r.author === "claude" ? "Claude" : "you"} in revision {r.revision},{" "}
            {timeAgo(r.at)}
          </span>
          <span className="by-acts">
            <button
              className="ghost"
              onClick={() => {
                setBody(r.body);
                setMode("edit");
              }}
            >
              Edit note
            </button>
            <button className="ghost" disabled={busy} onClick={() => act(() => api.reopenIssue(reviewId, issue.id))}>
              Reopen
            </button>
          </span>
        </div>
        <Markdown>{r.body}</Markdown>
      </div>
    );
  }

  if (!isResolvable(issue)) {
    return (
      <div className="resolution empty">
        Nothing to do here.
        <div className="acts">
          <button className="btn good" disabled={busy} onClick={() => act(() => api.resolveIssue(reviewId, issue.id, "resolved", "Acknowledged."))}>
            Acknowledge
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="resolution empty">
      Not resolved yet. When it is, write down what was done or why not, so the outcome reads without the comments.
      <div className="acts">
        <button className="btn primary" disabled={busy} onClick={() => act(() => api.addComment(reviewId, issue.id, FIX_IT_DIRECTIVE))}>
          Ask Claude to fix it
        </button>
        <button className="btn good" onClick={() => setMode("resolved")}>
          Resolve
        </button>
        <button className="btn" onClick={() => setMode("wontfix")}>
          Won't fix
        </button>
      </div>
    </div>
  );
}

function CommentsPart({
  issue,
  reviewId,
  claudeWorking,
  onChanged,
}: {
  issue: Issue;
  reviewId: string;
  claudeWorking: boolean;
  onChanged: () => void;
}) {
  const [shown, setShown] = useState(issue.status === "open" || issue.comments.length > 0);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const n = issue.comments.length;
  const turn = turnOf(issue, claudeWorking);

  const send = async () => {
    setBusy(true);
    try {
      await api.addComment(reviewId, issue.id, draft.trim());
      setDraft("");
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="thread">
      <button className={`toggle${shown ? " on" : ""}`} onClick={() => setShown(!shown)}>
        <svg viewBox="0 0 10 10" fill="currentColor">
          <path d="M3 1.5 7.5 5 3 8.5z" />
        </svg>
        {n ? `${n} comment${n === 1 ? "" : "s"}` : "Comments"}
      </button>
      {shown && (
        <>
          {issue.comments.map((c) => (
            <div key={c.id} className="cmt">
              <span className={`av ${c.author}`}>{c.author === "claude" ? "C" : "Y"}</span>
              <div>
                <div className="who">
                  <b>{c.author === "claude" ? "Claude" : "You"}</b>
                  {timeAgo(c.createdAt)}
                  {c.author === "user" && editing?.id !== c.id && (
                    <button
                      className="link-button"
                      title="Editing removes every later comment"
                      onClick={() => setEditing({ id: c.id, body: c.body })}
                    >
                      edit
                    </button>
                  )}
                </div>
                {editing?.id === c.id ? (
                  <div className="comment-edit">
                    <textarea rows={2} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
                    <div className="acts">
                      <button
                        className="btn"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await api.editComment(reviewId, issue.id, c.id, editing.body);
                            setEditing(null);
                            onChanged();
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        Save
                      </button>
                      <button className="btn" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <Markdown>{c.body}</Markdown>
                )}
              </div>
            </div>
          ))}
          {turn === "working" && (
            <div className="working-line">
              <i />
              Claude is working on this
            </div>
          )}
          {turn === "claude" && (
            <div className="waiting-line">
              <i />
              Waiting on Claude
            </div>
          )}
          <div className="reply">
            <textarea
              rows={2}
              placeholder="Add a comment"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && draft.trim()) send();
              }}
            />
            <div className="acts">
              <button className="btn" disabled={busy || !draft.trim()} onClick={send}>
                Comment
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export function IssueCard({
  issue,
  reviewId,
  root,
  editor,
  expanded,
  kbd,
  diffing,
  claudeWorking,
  onToggle,
  onOpenDiff,
  onChanged,
}: {
  issue: Issue;
  reviewId: string;
  // Absolute checkout path for editor links; null until known.
  root: string | null;
  editor: Editor;
  expanded: boolean;
  // Keyboard cursor is on this issue.
  kbd: boolean;
  // Its diff is showing in the drawer.
  diffing: boolean;
  claudeWorking: boolean;
  onToggle: () => void;
  onOpenDiff: (locationIndex: number) => void;
  onChanged: () => void;
}) {
  const closed = issue.status !== "open";
  const cls = [
    "issue",
    `sev-${issue.severity}`,
    expanded && "open",
    issue.status === "resolved" && "settled",
    issue.status === "wontfix" && "wontfix",
    kbd && "kbd",
    diffing && "diffing",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li className={cls} id={`issue-${issue.id}`}>
      <div className="row" onClick={onToggle}>
        <IssueBall issue={issue} />
        <div className="row-main">
          <div className="summary">
            <Markdown>{issue.summary}</Markdown>
          </div>
          <div className="where">
            <span className="kind">{issue.severity}</span>
            {issue.locations.map((loc, k) => (
              <LocationChip key={k} loc={loc} root={root} editor={editor} onDiff={() => onOpenDiff(k)} />
            ))}
            {!expanded && !closed && issue.comments.length > 0 && (
              <span>
                {issue.comments.length} comment{issue.comments.length === 1 ? "" : "s"}
              </span>
            )}
            {!expanded && issue.resolution && (
              <span className="outcome">
                <em>{issue.resolution.status === "wontfix" ? "Won't fix:" : "Resolved:"}</em> {plain(issue.resolution.body)}
              </span>
            )}
          </div>
        </div>
        <TurnPill issue={issue} claudeWorking={claudeWorking} />
      </div>
      {expanded && (
        <div className="body">
          <div className="part">
            <h3>Detail</h3>
            <div className="detail">
              <Markdown>{issue.detail}</Markdown>
            </div>
            {issue.suggestion && (
              <div className="suggestion">
                <div className="cap">Suggested change</div>
                <pre>{issue.suggestion}</pre>
              </div>
            )}
          </div>
          <div className="part">
            <h3>Resolution</h3>
            <ResolutionPart issue={issue} reviewId={reviewId} onChanged={onChanged} />
          </div>
          <div className="part">
            <CommentsPart issue={issue} reviewId={reviewId} claudeWorking={claudeWorking} onChanged={onChanged} />
          </div>
        </div>
      )}
    </li>
  );
}
