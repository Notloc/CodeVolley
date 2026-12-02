// Local mirror of the fields this app needs from shared/types.ts. Duplicated
// rather than imported to keep the web build fully decoupled from the
// daemon's TS project (see App.tsx's original note on this tradeoff).

export type Actor = "claude" | "user";
export type Severity = "issue" | "suggestion" | "question" | "nit";
export type IssueStatus = "open" | "resolved" | "wontfix";
export type ResolutionStatus = "resolved" | "wontfix";
export type ReviewStatus = "open" | "complete" | "reopened" | "closed";
export type Side = "NEW" | "OLD";
export type FileStatus = "added" | "modified" | "deleted" | "renamed" | "binary";
export type AnchorState = "current" | "outdated";
export type NoteKind = "progress" | "summary" | "note";

export interface Comment {
  id: string;
  author: Actor;
  body: string;
  createdAt: string;
}

export interface Anchor {
  revision: number;
  path: string;
  side: Side;
  line: number;
  endLine: number | null;
}

export interface Location {
  anchor: Anchor;
  currentAnchor: Anchor;
  anchorState: AnchorState;
}

export interface Resolution {
  status: ResolutionStatus;
  body: string;
  author: Actor;
  revision: number;
  at: string;
}

export interface Issue {
  id: string;
  severity: Severity;
  status: IssueStatus;
  summary: string;
  detail: string;
  author: Actor;
  createdAt: string;
  priority: number | null;
  locations: Location[];
  suggestion: string | null;
  resolution: Resolution | null;
  comments: Comment[];
  awaitingClaude: boolean;
  claudeThinking: boolean;
}

export interface Note {
  id: string;
  author: Actor;
  kind: NoteKind;
  body: string;
  createdAt: string;
}

export interface RevisionFile {
  path: string;
  status: FileStatus;
  oldPath?: string;
  // Stable across revisions when the file's content didn't change; absent on
  // revisions persisted before the daemon computed it.
  contentHash?: string;
}

export interface Revision {
  number: number;
  message: string | null;
  base: string;
  head: string;
  paths: string[];
  capturedAt: string;
  files: RevisionFile[];
}

export interface Review {
  id: string;
  title: string;
  status: ReviewStatus;
  createdAt: string;
  url: string;
  checkout?: string;
  revisions: Revision[];
  issues: Issue[];
  notes: Note[];
  lastSeq: number;
}

export type EventType =
  | "issue_created"
  | "comment_added"
  | "comment_edited"
  | "issue_resolved"
  | "issue_reopened"
  | "resolution_edited"
  | "issues_ordered"
  | "issue_attention_cleared"
  | "issue_focused"
  | "note_added"
  | "revision_submitted"
  | "user_done"
  | "review_completed"
  | "review_marked_reopened"
  | "review_closed"
  | "review_reopened";

export interface ReviewEvent {
  seq: number;
  createdAt: string;
  actor: Actor;
  type: EventType;
  payload: Record<string, unknown>;
}

export interface ReviewStats {
  updatedAt: string;
  completedAt: string | null;
  closedAt: string | null;
  revisions: number;
  files: number;
  issues: {
    total: number;
    open: number;
    needsYou: number;
    awaitingClaude: number;
    resolved: number;
    wontfix: number;
  };
  openBySeverity: Partial<Record<Severity, number>>;
  claudeThinking: boolean;
  headline: string | null;
}

export interface ReviewSummary {
  id: string;
  title: string;
  status: ReviewStatus;
  createdAt: string;
  checkout?: string;
  stats?: ReviewStats;
  listening?: boolean;
  online?: boolean;
}

export interface FileContent {
  path: string;
  status: FileStatus;
  oldPath?: string;
  oldContent: string | null;
  newContent: string | null;
  // Large files ship a unified diff here instead of full content; oldLines /
  // newLines are the real file lengths, for labelling the skipped-gap rows.
  patch?: string | null;
  oldLines?: number | null;
  newLines?: number | null;
}
