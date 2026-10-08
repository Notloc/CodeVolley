import type { Issue, Location, Review } from "./types.js";

// UI-only convention (nothing persisted): praise issues are plain callouts —
// acknowledging one closes it, there's no fix/won't-fix, and they don't count
// as open work in tabs or tree badges.
export function isResolvable(issue: Pick<Issue, "severity">): boolean {
  return issue.severity !== "praise";
}

// Issue ids are "t-<n>" (the prefix predates issues); the UI shows "#<n>".
export function issueNumber(id: string): string {
  return id.replace(/^t-/, "");
}

const idNum = (id: string) => Number(issueNumber(id)) || 0;

// Display order: open issues before closed ones, then Claude's priority
// (unranked last), then filing order.
export function orderIssues(issues: Issue[]): Issue[] {
  return [...issues].sort(
    (a, b) =>
      Number(a.status !== "open") - Number(b.status !== "open") ||
      (a.priority ?? Infinity) - (b.priority ?? Infinity) ||
      idNum(a.id) - idNum(b.id),
  );
}

export type Turn = "working" | "claude" | "you" | null;

// Whose move it is on an open issue. "working" only while a Claude session is
// live (claudeWorking) — a stale focus flag from a dead session would lie.
export function turnOf(issue: Issue, claudeWorking: boolean): Turn {
  if (issue.status !== "open") return null;
  if (issue.claudeThinking && claudeWorking) return "working";
  if (issue.awaitingClaude) return "claude";
  return "you";
}

export function isOutdated(loc: Location): boolean {
  return loc.anchorState === "outdated";
}

export function locationOnPath(issue: Issue, path: string): boolean {
  return issue.locations.some((l) => l.anchor.path === path || l.currentAnchor.path === path);
}

// The revision file a location's diff should be drawn from: the last revision
// its code was found in (the latest one, unless it's outdated).
export function revisionFileFor(review: Review, loc: Location) {
  const rev = review.revisions.find((r) => r.number === loc.currentAnchor.revision);
  const file = rev?.files.find((f) => f.path === loc.currentAnchor.path);
  return rev && file ? { revision: rev.number, file } : null;
}
