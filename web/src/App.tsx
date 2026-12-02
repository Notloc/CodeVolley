import { checkoutName } from "./checkout.js";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api.js";
import { DiffDrawer } from "./components/DiffDrawer.js";
import { DiffFile } from "./components/DiffFile.js";
import { FileTree } from "./components/FileTree.js";
import { IssueList } from "./components/IssueList.js";
import { LazyMount } from "./components/LazyMount.js";
import { IssueRefContext, type IssueRefHandler } from "./components/Markdown.js";
import { type DraftLocation, NewIssueForm } from "./components/NewIssueForm.js";
import { ReviewActions } from "./components/ReviewActions.js";
import { Overview } from "./components/Overview.js";
import { EDITORS, type Editor, setEditor, useEditor } from "./editor.js";
import { FILE_STATUS_LETTER } from "./fileStatus.js";
import { orderedFiles } from "./fileTree.js";
import { groupFiles, type Section } from "./sections.js";
import { toggleTheme } from "./theme.js";
import type { Review, RevisionFile, Side } from "./types.js";

function reviewIdFromPath(): string | null {
  const match = window.location.pathname.match(/^\/review\/([^/]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function TopBar({ review }: { review?: boolean }) {
  const editor = useEditor();
  return (
    <div className="app-bar">
      <a className="brand" href="/">
        <span className="brand-word">
          <span className="brand-code">Code</span>
          <span className="brand-volley">Volley</span>
        </span>
        <img className="brand-ball" src="/code-volley-icon.svg" alt="" width="40" height="40" />
      </a>
      {review && (
        <a className="crumb" href="/">
          All reviews
        </a>
      )}
      <div className="top-right">
        <select className="ghost" value={editor} onChange={(e) => setEditor(e.target.value as Editor)} aria-label="Open files in">
          {EDITORS.map((e) => (
            <option key={e.value} value={e.value}>
              Open in {e.label}
            </option>
          ))}
        </select>
        <button className="ghost" onClick={toggleTheme} aria-label="Toggle light and dark theme">
          Theme
        </button>
      </div>
    </div>
  );
}

function fileAnchorId(path: string): string {
  return `file-${path}`;
}

function FileSection({
  reviewId,
  revisionNumber,
  file,
  onLineClick,
}: {
  reviewId: string;
  revisionNumber: number;
  file: RevisionFile;
  onLineClick: (path: string, side: Side, line: number) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <section id={fileAnchorId(file.path)} className={`file-section${collapsed ? " collapsed" : ""}`}>
      <div className="file-section-header" onClick={() => setCollapsed((c) => !c)}>
        <span className="collapse-caret">{collapsed ? "▸" : "▾"}</span>
        <span className={`status-letter letter-${file.status}`} title={file.status}>{FILE_STATUS_LETTER[file.status]}</span>
        <span className="file-section-path">{file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}</span>
      </div>
      {!collapsed && (
        <LazyMount minHeight={120}>
          <DiffFile
            reviewId={reviewId}
            revisionNumber={revisionNumber}
            file={file}
            onLineClick={(side, line) => onLineClick(file.path, side, line)}
          />
        </LazyMount>
      )}
    </section>
  );
}

// Every review refresh produces fresh object identities for all files, so
// plain memo would never skip. Compare by value instead: a file section only
// re-renders (and re-diffs) when the revision or the file itself changed.
const MemoFileSection = memo(
  FileSection,
  (prev, next) =>
    prev.reviewId === next.reviewId &&
    prev.revisionNumber === next.revisionNumber &&
    prev.onLineClick === next.onLineClick &&
    prev.file.path === next.file.path &&
    prev.file.status === next.file.status &&
    prev.file.oldPath === next.file.oldPath &&
    prev.file.contentHash === next.file.contentHash,
);

type Tab = "issues" | "files";

function ReviewView({ id }: { id: string }) {
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  // Issues is the landing tab; Files is the full diff. Both stay mounted
  // (hidden via CSS) so drafts and fetched diffs survive tab flips — only the
  // window scroll needs saving per tab.
  const [tab, setTab] = useState<Tab>("issues");
  const tabScroll = useRef<Record<Tab, number>>({ issues: 0, files: 0 });
  const [focus, setFocus] = useState<{ id: string; nonce: number }>({ id: "", nonce: 0 });
  const [drawer, setDrawer] = useState<{ issueId: string; location: number } | null>(null);
  // null = no "New issue" form; otherwise its locations so far.
  const [draft, setDraft] = useState<DraftLocation[] | null>(null);
  const [pathFilter, setPathFilter] = useState<string | null>(null);
  const [listening, setListening] = useState<boolean | null>(null);
  const [online, setOnline] = useState(false);
  const [sections, setSections] = useState<Section[]>([]);
  const [repoRoot, setRepoRoot] = useState<string | null>(null);
  const [sectionFilter, setSectionFilter] = useState<string | null>(null);
  const editor = useEditor();

  const refresh = useCallback(() => {
    api.getReview(id).then(setReview).catch((err) => setError(String(err.message ?? err)));
  }, [id]);

  useEffect(refresh, [refresh]);

  // Per-workspace file-tree sections (config.json), plus the repository root
  // for editor links on reviews that predate recording their checkout.
  useEffect(() => {
    api
      .getConfig()
      .then((c) => {
        setSections(c.sections);
        setRepoRoot(c.repoRoot ?? null);
      })
      .catch(() => setSections([]));
  }, []);

  // Live updates: any event on this review means our snapshot is stale — a
  // full refetch is simple and correct, and get_review is cheap enough that
  // patching state incrementally isn't worth the risk of drifting out of sync
  // with the server's re-anchoring logic.
  useEffect(() => {
    if (!review) return;
    return api.subscribeToReviewStream(id, review.lastSeq, () => refresh());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, review !== null]);

  // Presence isn't pushed over SSE — poll it while the review is open.
  useEffect(() => {
    if (!review || review.status === "closed") {
      setListening(null);
      setOnline(false);
      return;
    }
    const poll = () =>
      api.getPresence(id).then((p) => {
        setListening(p.listening);
        setOnline(p.online);
      });
    poll();
    const interval = setInterval(poll, 4000);
    return () => clearInterval(interval);
  }, [id, review?.status]);

  // Scroll-spy: highlight whichever file is front-and-center in the viewport.
  // Every file's `.file-section` wrapper is always in the DOM (even lazy ones),
  // so we pick the section whose top is closest above a reference line. Only
  // meaningful while the Files tab is showing (hidden sections measure 0,0).
  useEffect(() => {
    if (tab !== "files") return;
    let raf = 0;
    const compute = () => {
      raf = 0;
      const refY = window.innerHeight * 0.35;
      let active: string | null = null;
      let activeTop = -Infinity;
      for (const el of document.querySelectorAll<HTMLElement>(".file-section")) {
        const top = el.getBoundingClientRect().top;
        if (top <= refY && top > activeTop) {
          activeTop = top;
          active = el.id.slice("file-".length);
        }
      }
      const first = document.querySelector<HTMLElement>(".file-section");
      if (!active && first) active = first.id.slice("file-".length);
      if (active) setSelectedPath((prev) => (prev === active ? prev : active));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(compute);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    compute();
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, review !== null, tab]);

  const switchTab = useCallback(
    (next: Tab) => {
      setTab((cur) => {
        if (cur === next) return cur;
        tabScroll.current[cur] = window.scrollY;
        requestAnimationFrame(() => window.scrollTo(0, tabScroll.current[next]));
        return next;
      });
    },
    [],
  );

  const focusIssue = useCallback(
    (issueId: string) => {
      switchTab("issues");
      setFocus((f) => ({ id: issueId, nonce: f.nonce + 1 }));
    },
    [switchTab],
  );

  // Clicking a line number (Files tab or drawer) starts — or adds to — a new
  // issue at that line, shown at the top of the issue list.
  const addDraftLocation = useCallback(
    (path: string, side: Side, line: number) => {
      setDraft((prev) => [...(prev ?? []), { path, side, line }]);
      switchTab("issues");
      requestAnimationFrame(() => document.querySelector(".new-issue")?.scrollIntoView({ behavior: "smooth", block: "center" }));
    },
    [switchTab],
  );

  const closeDrawer = useCallback(() => setDrawer(null), []);

  // Stable handler for issue references in Markdown: the context value's
  // identity never changes (a changing value would re-render every Markdown
  // consumer); behaviour reads the latest review through this ref.
  const issueRefImpl = useRef<IssueRefHandler>({ open: () => {}, summaryFor: () => undefined });
  const issueRefHandler = useMemo<IssueRefHandler>(
    () => ({
      open: (issueId) => issueRefImpl.current.open(issueId),
      summaryFor: (issueId) => issueRefImpl.current.summaryFor(issueId),
    }),
    [],
  );

  if (error) return <div className="error">Failed to load review: {error}</div>;
  if (!review) return <div className="loading">Loading review…</div>;

  const revision = review.revisions[review.revisions.length - 1];

  issueRefImpl.current = {
    open: focusIssue,
    summaryFor: (issueId) => review.issues.find((i) => i.id === issueId)?.summary,
  };

  // Group files into workspace sections (flat single group when unconfigured).
  // The stack renders in the same grouped order so it matches the tree.
  const groups = groupFiles(revision.files, sections);
  // When a section is soloed via its eye toggle, the stack shows only it.
  const stackGroups = sectionFilter ? groups.filter((g) => g.name === sectionFilter) : groups;
  const toggleSectionFilter = (name: string) => setSectionFilter((prev) => (prev === name ? null : name));

  // Claude is actively working this review (online session, not parked in a
  // wait) — drives the "Claude is working" indicator on his focused issue.
  const claudeWorking = review.status !== "closed" && online && listening === false;
  const root = review.checkout ?? repoRoot;

  const scrollToFile = (path: string) => {
    setSelectedPath(path);
    // Lazily-mounting file sections grow from their placeholder height as we
    // scroll past them, shifting the target — so a single smooth scroll lands
    // short. Re-snap to the target until its position stops moving.
    const anchorId = fileAnchorId(path);
    let lastTop = NaN;
    let stable = 0;
    const startedAt = Date.now();
    const settle = () => {
      const el = document.getElementById(anchorId);
      if (!el) return;
      const top = Math.round(el.getBoundingClientRect().top);
      if (Math.abs(top) > 2) el.scrollIntoView({ block: "start" });
      stable = top === lastTop ? stable + 1 : 0;
      lastTop = top;
      if (stable < 3 && Date.now() - startedAt < 2500) setTimeout(settle, 60);
    };
    settle();
  };

  const openCount = review.issues.filter((i) => i.status === "open").length;
  const drawerIssue = drawer ? (review.issues.find((i) => i.id === drawer.issueId) ?? null) : null;

  return (
    <IssueRefContext.Provider value={issueRefHandler}>
      <TopBar review />
      <div className={`review${drawerIssue ? " drawer-open" : ""}`}>
        <div className="review-head">
          <header>
            <h1>{review.title}</h1>
            <span className={`status status-${review.status}`}>{review.status}</span>
          </header>
          <p className="sub-meta">
            Revision {revision.number} of{" "}
            <span className="mono">
              {revision.base.slice(0, 7)}…{revision.head === "WORKTREE" ? "worktree" : revision.head.slice(0, 7)}
            </span>
            {review.checkout && (
              <>
                , captured from{" "}
                <span className="mono" title={review.checkout}>
                  {checkoutName(review.checkout)}
                </span>
              </>
            )}
          </p>

          <ReviewActions reviewId={id} status={review.status} notes={review.notes} listening={listening} onChanged={refresh} />

          {review.status === "complete" && (
            <div className="closed-banner complete-banner">
              Review complete — the changes are ready to land on the real branch. Close it once they have.
            </div>
          )}

          {review.status === "reopened" && (
            <div className="closed-banner reopened-banner">
              Review reopened — the change isn't approved; it needs more work and a new review. Close it once it's been closed out.
            </div>
          )}

          {review.status === "closed" && (
            <div className="closed-banner">
              Review closed. {[...review.notes].reverse().find((n) => n.kind === "summary")?.body}
            </div>
          )}

          <div className="review-tabs">
            <button className={`review-tab${tab === "issues" ? " active" : ""}`} onClick={() => switchTab("issues")}>
              Issues
              {openCount > 0 && <span className="tab-count">{openCount}</span>}
            </button>
            <button className={`review-tab${tab === "files" ? " active" : ""}`} onClick={() => switchTab("files")}>
              Files
              <span className="tab-count">{revision.files.length}</span>
            </button>
          </div>
        </div>

        <div className={`issues-page${tab === "issues" ? "" : " tab-hidden"}`}>
          {draft && (
            <NewIssueForm
              reviewId={id}
              files={revision.files.filter((f) => f.status !== "binary")}
              locations={draft}
              onLocationsChange={setDraft}
              onClose={() => setDraft(null)}
              onCreated={(issueId) => {
                setDraft(null);
                refresh();
                setTimeout(() => focusIssue(issueId), 300);
              }}
            />
          )}
          <IssueList
            reviewId={id}
            issues={review.issues}
            root={root}
            editor={editor}
            claudeWorking={claudeWorking}
            active={tab === "issues"}
            focus={focus}
            pathFilter={pathFilter}
            diffing={drawer?.issueId ?? null}
            newIssueOpen={draft !== null}
            onClearPathFilter={() => setPathFilter(null)}
            onNewIssue={() => setDraft([])}
            onOpenDiff={(issueId, location) => setDrawer({ issueId, location })}
            onCloseDiff={closeDrawer}
            onChanged={refresh}
          />
        </div>

        <div className={`review-body${tab === "files" ? "" : " tab-hidden"}`}>
          <FileTree
            groups={groups}
            issues={review.issues}
            selectedPath={selectedPath}
            onSelect={scrollToFile}
            onOpenIssues={(path) => {
              setPathFilter(path);
              switchTab("issues");
            }}
            sectionFilter={sectionFilter}
            onFilterSection={toggleSectionFilter}
          />
          {revision.files.length === 0 ? (
            <div className="empty">No files changed.</div>
          ) : (
            <div className="diff-stack">
              {stackGroups.map((group) => (
                <div key={group.name ?? "__all"} className="stack-group">
                  {group.name && <div className="stack-section">{group.name}</div>}
                  {orderedFiles(group.files).map((f) => (
                    <MemoFileSection
                      key={f.path}
                      reviewId={id}
                      revisionNumber={revision.number}
                      file={f}
                      onLineClick={addDraftLocation}
                    />
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <DiffDrawer
        review={review}
        issue={drawerIssue}
        locationIndex={drawer?.location ?? 0}
        root={root}
        editor={editor}
        onSelectLocation={(location) => drawer && setDrawer({ ...drawer, location })}
        onLineClick={addDraftLocation}
        onClose={closeDrawer}
      />
    </IssueRefContext.Provider>
  );
}

export function App() {
  const id = reviewIdFromPath();

  if (!id) {
    return (
      <>
        <TopBar />
        <div className="landing">
          <Overview />
        </div>
      </>
    );
  }

  return <ReviewView id={id} />;
}
