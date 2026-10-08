import { useState } from "react";
import * as api from "../api.js";
import type { RevisionFile, Severity, Side } from "../types.js";

const SEVERITIES: Severity[] = ["issue", "suggestion", "question", "nit", "praise"];

export interface DraftLocation {
  path: string;
  line: number;
  side: Side;
}

// Filing an issue from the UI. Locations are edited as rows; the diff drawer
// and the Files tab add rows by clicking a line number (see App's draft state).
export function NewIssueForm({
  reviewId,
  files,
  locations,
  onLocationsChange,
  onClose,
  onCreated,
}: {
  reviewId: string;
  // Files of the latest revision that can carry a location (binary excluded).
  files: RevisionFile[];
  locations: DraftLocation[];
  onLocationsChange: (locations: DraftLocation[]) => void;
  onClose: () => void;
  onCreated: (issueId: string) => void;
}) {
  const [severity, setSeverity] = useState<Severity>("question");
  const [summary, setSummary] = useState("");
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = (i: number, patch: Partial<DraftLocation>) =>
    onLocationsChange(locations.map((l, k) => (k === i ? { ...l, ...patch } : l)));

  const valid = summary.trim().length > 0 && locations.length > 0 && locations.every((l) => l.path && l.line > 0);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const { issue } = await api.createIssue(reviewId, {
        severity,
        summary: summary.trim(),
        detail: detail.trim(),
        locations: locations.map((l) => ({ path: l.path, line: l.line, side: l.side })),
      });
      onCreated(issue);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="new-issue">
      <div className="new-issue-head">
        <h2>New issue</h2>
        <select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)} aria-label="Type">
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s[0].toUpperCase() + s.slice(1)}
            </option>
          ))}
        </select>
      </div>
      <input
        type="text"
        autoFocus
        placeholder="Summary, one line"
        value={summary}
        onChange={(e) => setSummary(e.target.value)}
      />
      <textarea rows={3} placeholder="Detail (Markdown)" value={detail} onChange={(e) => setDetail(e.target.value)} />
      <div className="new-issue-locs">
        {locations.map((l, i) => (
          <div key={i} className="new-issue-loc">
            <select value={l.path} onChange={(e) => update(i, { path: e.target.value })} aria-label="File">
              {!l.path && <option value="">Choose a file</option>}
              {files.map((f) => (
                <option key={f.path} value={f.path}>
                  {f.path}
                </option>
              ))}
            </select>
            <input
              type="number"
              min={1}
              value={l.line || ""}
              placeholder="Line"
              aria-label="Line"
              onChange={(e) => update(i, { line: Number(e.target.value) })}
            />
            <select value={l.side} onChange={(e) => update(i, { side: e.target.value as Side })} aria-label="Side">
              <option value="NEW">New</option>
              <option value="OLD">Old</option>
            </select>
            <button className="ghost" aria-label="Remove location" onClick={() => onLocationsChange(locations.filter((_, k) => k !== i))}>
              Remove
            </button>
          </div>
        ))}
        <p className="new-issue-hint">
          <button className="link-button" onClick={() => onLocationsChange([...locations, { path: files[0]?.path ?? "", line: 1, side: "NEW" }])}>
            Add a location
          </button>{" "}
          or click a line number in a diff.
        </p>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="acts">
        <button className="btn primary" disabled={busy || !valid} onClick={submit}>
          File issue
        </button>
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
