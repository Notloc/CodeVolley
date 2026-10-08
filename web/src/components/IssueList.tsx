import { useEffect, useMemo, useRef, useState } from "react";
import { type Editor, editorUrl } from "../editor.js";
import { isResolvable, issueNumber, locationOnPath, orderIssues, turnOf } from "../issues.js";
import type { Issue, Severity } from "../types.js";
import { IssueCard } from "./IssueCard.js";

const SEVERITIES: Severity[] = ["issue", "suggestion", "question", "nit", "praise"];

type StatusFilter = "open" | "you" | "closed" | "all";

export function IssueList({
  reviewId,
  issues,
  root,
  editor,
  claudeWorking,
  active,
  focus,
  pathFilter,
  diffing,
  newIssueOpen,
  onClearPathFilter,
  onNewIssue,
  onOpenDiff,
  onCloseDiff,
  onChanged,
}: {
  reviewId: string;
  issues: Issue[];
  root: string | null;
  editor: Editor;
  claudeWorking: boolean;
  // Whether this tab is showing — keyboard shortcuts only apply then.
  active: boolean;
  // Bumped to bring an issue into view, expanded (issue refs, tree badges).
  focus: { id: string; nonce: number };
  // Set by a file-tree badge: only issues pointing into this file.
  pathFilter: string | null;
  // The issue whose diff is in the drawer.
  diffing: string | null;
  newIssueOpen: boolean;
  onClearPathFilter: () => void;
  onNewIssue: () => void;
  onOpenDiff: (issueId: string, locationIndex: number) => void;
  onCloseDiff: () => void;
  onChanged: () => void;
}) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
  const [types, setTypes] = useState<Set<Severity>>(new Set());
  const [kbdIdx, setKbdIdx] = useState(0);

  const ordered = useMemo(() => orderIssues(issues), [issues]);

  // Expanded set. Starts with the top open issue; an issue that closes folds
  // away on its own (its resolution shows in the collapsed row).
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const first = ordered.find((i) => i.status === "open");
    return new Set(first ? [first.id] : []);
  });
  const lastStatus = useRef(new Map(issues.map((i) => [i.id, i.status])));
  useEffect(() => {
    const closedNow = issues.filter((i) => i.status !== "open" && lastStatus.current.get(i.id) === "open");
    if (closedNow.length > 0) {
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const i of closedNow) next.delete(i.id);
        return next;
      });
    }
    lastStatus.current = new Map(issues.map((i) => [i.id, i.status]));
  }, [issues]);

  const matchesStatus = (i: Issue, f: StatusFilter) =>
    f === "all" ||
    (f === "open" && i.status === "open") ||
    (f === "closed" && i.status !== "open") ||
    (f === "you" && turnOf(i, claudeWorking) === "you");

  const visible = ordered.filter(
    (i) =>
      matchesStatus(i, statusFilter) &&
      (types.size === 0 || types.has(i.severity)) &&
      (pathFilter === null || locationOnPath(i, pathFilter)),
  );
  const cursor = Math.min(kbdIdx, Math.max(0, visible.length - 1));

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Focus requests: make the issue visible (dropping filters that hide it),
  // expand it, and scroll it to the middle.
  useEffect(() => {
    if (!focus.nonce) return;
    const target = issues.find((i) => i.id === focus.id);
    if (!target) return;
    if (!matchesStatus(target, statusFilter)) setStatusFilter("all");
    if (types.size > 0 && !types.has(target.severity)) setTypes(new Set());
    if (pathFilter !== null && !locationOnPath(target, pathFilter)) onClearPathFilter();
    setExpanded((prev) => new Set(prev).add(target.id));
    requestAnimationFrame(() =>
      document.getElementById(`issue-${target.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus.nonce]);

  // j/k move the cursor, enter expands, o opens in the editor, d shows the diff.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement).matches("textarea, input, select")) return;
      const cur = visible[cursor];
      let next = cursor;
      if (e.key === "j") next = Math.min(visible.length - 1, cursor + 1);
      else if (e.key === "k") next = Math.max(0, cursor - 1);
      else if (e.key === "Enter" && cur) return toggle(cur.id);
      else if (e.key === "o" && cur && root) return void (window.location.href = editorUrl(editor, root, cur.locations[0].currentAnchor));
      else if (e.key === "d" && cur) return diffing === cur.id ? onCloseDiff() : onOpenDiff(cur.id, 0);
      else return;
      e.preventDefault();
      setKbdIdx(next);
      // Keep the drawer following the cursor once it's open.
      if (diffing && visible[next]) onOpenDiff(visible[next].id, 0);
      requestAnimationFrame(() => document.querySelector(".issue.kbd")?.scrollIntoView({ block: "nearest" }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const counts = {
    open: issues.filter((i) => i.status === "open").length,
    you: issues.filter((i) => turnOf(i, claudeWorking) === "you").length,
    closed: issues.filter((i) => i.status !== "open").length,
    all: issues.length,
  };
  const resolvable = issues.filter(isResolvable);
  const closedResolvable = resolvable.filter((i) => i.status !== "open").length;

  return (
    <div className="issues-view">
      {issues.length > 0 && (
        <div className="rally">
          <div className="court">
            {ordered.map((i) => (
              <button
                key={i.id}
                className={`pip sev-${i.severity}${i.status === "resolved" ? " settled" : ""}${i.status === "wontfix" ? " wontfix" : ""}`}
                title={`#${issueNumber(i.id)} ${i.summary}`}
                onClick={() => {
                  if (!visible.includes(i)) {
                    setStatusFilter("all");
                    setTypes(new Set());
                    onClearPathFilter();
                  }
                  setExpanded((prev) => new Set(prev).add(i.id));
                  requestAnimationFrame(() =>
                    document.getElementById(`issue-${i.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }),
                  );
                }}
              >
                {i.status === "resolved" ? "✓" : ""}
              </button>
            ))}
          </div>
          <div className="rally-text">
            <b>
              {closedResolvable} of {resolvable.length}
            </b>{" "}
            closed, <b>{counts.you}</b> need{counts.you === 1 ? "s" : ""} you
          </div>
        </div>
      )}

      <div className="filters">
        <div className="seg">
          {(
            [
              ["open", "Open"],
              ["you", "Needs you"],
              ["closed", "Closed"],
              ["all", "All"],
            ] as [StatusFilter, string][]
          ).map(([k, label]) => (
            <button key={k} className={statusFilter === k ? "on" : ""} onClick={() => setStatusFilter(k)}>
              {label}
              <span className="n">{counts[k]}</span>
            </button>
          ))}
        </div>
        <div className="types">
          {SEVERITIES.map((s) => (
            <button
              key={s}
              className={`chip sev-${s}${types.has(s) ? " on" : ""}`}
              onClick={() =>
                setTypes((prev) => {
                  const next = new Set(prev);
                  if (next.has(s)) next.delete(s);
                  else next.add(s);
                  return next;
                })
              }
            >
              <span className="dot" />
              {s}
            </button>
          ))}
        </div>
        {pathFilter && (
          <button className="chip path-chip on" title="Show issues in every file" onClick={onClearPathFilter}>
            {pathFilter.split("/").pop()} ✕
          </button>
        )}
        {!newIssueOpen && (
          <button className="btn new-issue-btn" onClick={onNewIssue}>
            New issue
          </button>
        )}
      </div>

      <ol className="issues">
        {visible.map((i, idx) => (
          <IssueCard
            key={i.id}
            issue={i}
            reviewId={reviewId}
            root={root}
            editor={editor}
            expanded={expanded.has(i.id)}
            kbd={idx === cursor}
            diffing={diffing === i.id}
            claudeWorking={claudeWorking}
            onToggle={() => {
              setKbdIdx(idx);
              toggle(i.id);
            }}
            onOpenDiff={(k) => onOpenDiff(i.id, k)}
            onChanged={onChanged}
          />
        ))}
        {visible.length === 0 && (
          <li className="none">
            {issues.length === 0
              ? "No issues yet. They appear here as Claude files them."
              : statusFilter === "you"
                ? "Nothing needs you right now."
                : "No issues match these filters."}
          </li>
        )}
      </ol>

      {issues.length > 0 && (
        <div className="keys">
          <span>
            <kbd>j</kbd> <kbd>k</kbd> move
          </span>
          <span>
            <kbd>enter</kbd> expand
          </span>
          <span>
            <kbd>o</kbd> open in editor
          </span>
          <span>
            <kbd>d</kbd> show diff
          </span>
          <span>
            <kbd>esc</kbd> close diff
          </span>
        </div>
      )}
    </div>
  );
}
