import { useCallback, useEffect, useMemo, useState } from "react";
import * as api from "../api.js";
import { checkoutName } from "../checkout.js";
import type { ReviewStats, ReviewSummary, Severity } from "../types.js";

const SEVERITIES: Severity[] = ["issue", "suggestion", "question", "nit"];

type Tab = "active" | "closed";
type Range = "7d" | "30d" | "90d" | "all" | "custom";
const RANGE_DAYS: Record<Exclude<Range, "all" | "custom">, number> = { "7d": 7, "30d": 30, "90d": 90 };

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.round(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

// Local-midnight bounds for <input type="date"> values ("YYYY-MM-DD").
const dayStart = (d: string) => new Date(`${d}T00:00:00`).getTime();
const dayEnd = (d: string) => new Date(`${d}T23:59:59.999`).getTime();

function initialTab(): Tab {
  return new URLSearchParams(window.location.search).get("tab") === "closed" ? "closed" : "active";
}

export function Overview() {
  const [reviews, setReviews] = useState<ReviewSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTabState] = useState<Tab>(initialTab);
  const [range, setRange] = useState<Range>("30d");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [undo, setUndo] = useState<ReviewSummary | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());

  const setTab = (t: Tab) => {
    setTabState(t);
    const url = new URL(window.location.href);
    if (t === "closed") url.searchParams.set("tab", "closed");
    else url.searchParams.delete("tab");
    window.history.replaceState(null, "", url);
  };

  const load = useCallback(
    () =>
      api
        .listReviews()
        .then((r) => {
          setReviews(r);
          setError(null);
        })
        .catch((err) => setError(String(err.message ?? err))),
    [],
  );

  // Poll so new reviews, presence and issue counts stay current — there's no
  // global event stream, only per-review SSE.
  useEffect(() => {
    load();
    const interval = setInterval(load, 5000);
    return () => clearInterval(interval);
  }, [load]);

  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 8000);
    return () => clearTimeout(t);
  }, [undo]);

  async function act(r: ReviewSummary, fn: () => Promise<unknown>) {
    setBusy((b) => new Set(b).add(r.id));
    try {
      await fn();
    } catch (err) {
      setError(String((err as Error).message ?? err));
    } finally {
      setBusy((b) => {
        const next = new Set(b);
        next.delete(r.id);
        return next;
      });
      await load();
    }
  }

  const complete = (r: ReviewSummary) => act(r, () => api.completeReview(r.id));
  const markReopened = (r: ReviewSummary) => act(r, () => api.markReopened(r.id));
  const close = (r: ReviewSummary) =>
    act(r, async () => {
      await api.closeReview(r.id);
      setUndo(r);
    });
  const reopen = (r: ReviewSummary) =>
    act(r, async () => {
      await api.reopenReview(r.id);
      setUndo(null);
    });

  const open = useMemo(() => (reviews ?? []).filter((r) => r.status === "open"), [reviews]);
  // Oldest completion first: the queue of changes waiting to land.
  const completed = useMemo(
    () =>
      (reviews ?? [])
        .filter((r) => r.status === "complete")
        .sort((a, b) => (a.stats?.completedAt ?? "").localeCompare(b.stats?.completedAt ?? "")),
    [reviews],
  );
  // Oldest first, like completed: the queue waiting to be closed out.
  const reopened = useMemo(
    () =>
      (reviews ?? [])
        .filter((r) => r.status === "reopened")
        .sort((a, b) => (a.stats?.completedAt ?? "").localeCompare(b.stats?.completedAt ?? "")),
    [reviews],
  );
  const closedAll = useMemo(
    () =>
      (reviews ?? [])
        .filter((r) => r.status === "closed")
        .sort((a, b) => closedAt(b).localeCompare(closedAt(a))),
    [reviews],
  );
  const closed = useMemo(() => {
    let lo = -Infinity;
    let hi = Infinity;
    if (range === "custom") {
      if (from) lo = dayStart(from);
      if (to) hi = dayEnd(to);
    } else if (range !== "all") {
      lo = Date.now() - RANGE_DAYS[range] * 86_400_000;
    }
    return closedAll.filter((r) => {
      const t = new Date(closedAt(r)).getTime();
      return t >= lo && t <= hi;
    });
  }, [closedAll, range, from, to]);

  if (!reviews) {
    return error ? <div className="error">Failed to load reviews: {error}</div> : <div className="loading">Loading reviews…</div>;
  }

  const needsYou = open.reduce((n, r) => n + (r.stats?.issues.needsYou ?? 0), 0);

  return (
    <div className="overview">
      <div className="overview-head">
        <div className="seg">
          <button className={tab === "active" ? "on" : ""} onClick={() => setTab("active")}>
            Active <span className="n">{open.length + completed.length + reopened.length}</span>
          </button>
          <button className={tab === "closed" ? "on" : ""} onClick={() => setTab("closed")}>
            Closed <span className="n">{closedAll.length}</span>
          </button>
        </div>
        {tab === "active" && open.length > 0 && (
          <span className="overview-sum">
            {needsYou > 0 ? (
              <>
                <b>{needsYou}</b> issue{needsYou === 1 ? "" : "s"} waiting on you
              </>
            ) : (
              "Nothing waiting on you"
            )}
          </span>
        )}
        {tab === "closed" && (
          <div className="range">
            <div className="seg">
              {(["7d", "30d", "90d", "all", "custom"] as Range[]).map((r) => (
                <button key={r} className={range === r ? "on" : ""} onClick={() => setRange(r)}>
                  {r === "all" ? "All" : r === "custom" ? "Range" : `Last ${r}`}
                </button>
              ))}
            </div>
            {range === "custom" && (
              <span className="range-dates">
                <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="Closed from" />
                <span>–</span>
                <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="Closed until" />
              </span>
            )}
          </div>
        )}
      </div>

      {error && <div className="error">{error}</div>}

      {tab === "active" && open.length === 0 && completed.length === 0 && reopened.length === 0 && (
        <p className="empty">No open reviews. Claude starts one with create_review.</p>
      )}

      {tab === "active" && open.length > 0 && (
        <section className="bucket">
          {completed.length + reopened.length > 0 && <h2 className="bucket-title">In review</h2>}
          <div className="review-cards">
            {open.map((r) => (
              <ReviewCard
                key={r.id}
                review={r}
                busy={busy.has(r.id)}
                onComplete={() => complete(r)}
                onMarkReopened={() => markReopened(r)}
                onClose={() => close(r)}
              />
            ))}
          </div>
        </section>
      )}

      {tab === "active" && completed.length > 0 && (
        <section className="bucket">
          <h2 className="bucket-title">
            Complete <span className="bucket-hint">ready to land on the real branch</span>
          </h2>
          <div className="review-cards">
            {completed.map((r) => (
              <ReviewCard key={r.id} review={r} busy={busy.has(r.id)} onReopen={() => reopen(r)} onClose={() => close(r)} />
            ))}
          </div>
        </section>
      )}

      {tab === "active" && reopened.length > 0 && (
        <section className="bucket">
          <h2 className="bucket-title">
            Reopened <span className="bucket-hint">not approved; needs more work and a new review</span>
          </h2>
          <div className="review-cards">
            {reopened.map((r) => (
              <ReviewCard key={r.id} review={r} busy={busy.has(r.id)} onReopen={() => reopen(r)} onClose={() => close(r)} />
            ))}
          </div>
        </section>
      )}

      {tab === "closed" &&
        (closed.length === 0 ? (
          <p className="empty">{closedAll.length === 0 ? "No closed reviews yet." : "No reviews closed in this range."}</p>
        ) : (
          <div className="review-cards">
            {closed.map((r) => (
              <ReviewCard key={r.id} review={r} busy={busy.has(r.id)} onReopen={() => reopen(r)} />
            ))}
          </div>
        ))}

      {undo && (
        <div className="toast" role="status">
          Closed “{undo.title}”
          <button className="btn" onClick={() => reopen(undo)}>
            Undo
          </button>
        </div>
      )}
    </div>
  );
}

function closedAt(r: ReviewSummary): string {
  return r.stats?.closedAt ?? r.stats?.updatedAt ?? r.createdAt;
}

function ReviewCard({
  review: r,
  busy,
  onComplete,
  onMarkReopened,
  onClose,
  onReopen,
}: {
  review: ReviewSummary;
  busy: boolean;
  onComplete?: () => void;
  onMarkReopened?: () => void;
  onClose?: () => void;
  onReopen?: () => void;
}) {
  const s = r.stats;
  const isOpen = r.status === "open";
  // Complete or reopened: reviewing is over, with a verdict.
  const isFinished = r.status === "complete" || r.status === "reopened";
  const presence = r.status === "closed" ? null : r.listening ? "listening" : r.online && s?.claudeThinking ? "working" : null;
  const attention = isOpen && s ? (s.issues.needsYou > 0 ? "you" : s.issues.awaitingClaude > 0 ? "claude" : null) : null;

  return (
    <article className={`review-card status-${r.status}${attention === "you" ? " needs-you" : ""}`}>
      <header className="rc-head">
        <a className="rc-title" href={`/review/${encodeURIComponent(r.id)}`}>
          {r.title}
        </a>
        <span className="rc-badges">
          {presence && (
            <span className={`rc-presence ${presence}`} title={presence === "listening" ? "Claude is listening" : "Claude is working"}>
              {presence === "listening" ? "Listening" : "Working"}
            </span>
          )}
          <span className={`status status-${r.status} rc-status`}>{r.status}</span>
        </span>
      </header>

      <div className="rc-meta">
        {r.checkout && (
          <span className="checkout-label" title={r.checkout}>
            {checkoutName(r.checkout)}
          </span>
        )}
        {s && (
          <span>
            rev {s.revisions} · {s.files} file{s.files === 1 ? "" : "s"}
          </span>
        )}
        <span title={new Date((isOpen ? s?.updatedAt : isFinished ? s?.completedAt : closedAt(r)) ?? r.createdAt).toLocaleString()}>
          {isOpen
            ? `active ${timeAgo(s?.updatedAt ?? r.createdAt)}`
            : isFinished
              ? `${r.status === "complete" ? "completed" : "reopened"} ${timeAgo(s?.completedAt ?? s?.updatedAt ?? r.createdAt)}`
              : `closed ${shortDate(closedAt(r))}`}
        </span>
      </div>

      {s && <IssueBar stats={s} />}

      {s && (
        <div className="rc-counts">
          {s.issues.total === 0 ? (
            <span className="muted">No issues filed</span>
          ) : (
            <>
              <span>
                <b>{s.issues.resolved + s.issues.wontfix}</b> of {s.issues.total} closed
              </span>
              {isOpen && s.issues.needsYou > 0 && <span className="rc-you">{s.issues.needsYou} need you</span>}
              {isOpen && s.issues.awaitingClaude > 0 && <span className="muted">{s.issues.awaitingClaude} with Claude</span>}
              {!isOpen && s.issues.open > 0 && <span className="muted">{s.issues.open} left open</span>}
            </>
          )}
        </div>
      )}

      {s?.headline && <p className="rc-headline">{s.headline}</p>}

      <footer className="rc-foot">
        {onComplete && (
          <button className="btn" disabled={busy} onClick={onComplete} title="Reviewing is done; the changes are ready to land">
            Complete
          </button>
        )}
        {onMarkReopened && (
          <button className="btn" disabled={busy} onClick={onMarkReopened} title="Reviewing is done, but the changes need more work">
            Reopened
          </button>
        )}
        {onReopen && (
          <button className="btn" disabled={busy} onClick={onReopen}>
            {isFinished ? "Back to review" : "Reopen"}
          </button>
        )}
        {onClose && (
          <button className="btn" disabled={busy} onClick={onClose} title="Close this review (no summary needed)">
            Close
          </button>
        )}
      </footer>
    </article>
  );
}

// One segment per issue: closed ones first (settled / won't fix), then the
// open ones coloured by severity.
function IssueBar({ stats: s }: { stats: ReviewStats }) {
  if (s.issues.total === 0) return <div className="rc-bar empty" />;
  const pct = (n: number) => `${(n / s.issues.total) * 100}%`;
  return (
    <div className="rc-bar" aria-hidden>
      {s.issues.resolved > 0 && <span className="seg-resolved" style={{ width: pct(s.issues.resolved) }} />}
      {s.issues.wontfix > 0 && <span className="seg-wontfix" style={{ width: pct(s.issues.wontfix) }} />}
      {SEVERITIES.map((sev) => {
        const n = s.openBySeverity[sev] ?? 0;
        return n > 0 ? <span key={sev} className={`sev-${sev}`} style={{ width: pct(n) }} /> : null;
      })}
    </div>
  );
}
