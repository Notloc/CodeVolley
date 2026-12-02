#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as daemon from "./daemon-client.js";

const server = new McpServer({ name: "CodeVolley", version: "0.0.0" });

function toToolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

server.registerTool(
  "create_review",
  {
    description: "Create a review and capture revision 1.",
    inputSchema: {
      title: z.string(),
      base: z.string().describe("Required committish — pass a merge-base SHA for branch reviews"),
      head: z.string().optional().describe('Committish, default "WORKTREE"'),
      paths: z.array(z.string()).optional().describe("Optional git pathspecs"),
    },
  },
  async (args) => {
    try {
      const result = await daemon.createReview({
        title: args.title,
        base: args.base,
        head: args.head ?? "WORKTREE",
        paths: args.paths,
      });
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    } catch (err) {
      return toToolError(err);
    }
  },
);

server.registerTool(
  "list_reviews",
  {
    description:
      "List the repository's reviews with a summary of each: status, the checkout (main or worktree path) it was captured from, issue counts, and when it was completed, marked reopened or closed. Use it to find `complete` reviews whose changes are waiting to land, and `reopened` ones waiting to be closed out without landing.",
    inputSchema: {
      status: z
        .array(z.enum(["open", "complete", "reopened", "closed"]))
        .optional()
        .describe("Only reviews in these states (default: open, complete and reopened)"),
    },
  },
  async (args) => {
    try {
      const want = new Set(args.status ?? ["open", "complete", "reopened"]);
      const result = (await daemon.listReviews()).filter((r) => want.has(r.status));
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    } catch (err) {
      return toToolError(err);
    }
  },
);

server.registerTool(
  "get_review",
  {
    description: "Full state snapshot of a review — the resume/recovery tool.",
    inputSchema: {
      review: z.string().describe("Review id or title"),
      status: z.array(z.enum(["open", "resolved", "wontfix"])).optional(),
      path: z.string().nullable().optional().describe("Only issues with a location on this path"),
    },
  },
  async (args) => {
    try {
      const result = await daemon.getReview(args);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    } catch (err) {
      return toToolError(err);
    }
  },
);

// Every issue tool returns the daemon's JSON result as text, or the daemon's
// error message as a tool error.
async function run(fn: () => Promise<unknown>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await fn()) }] };
  } catch (err) {
    return toToolError(err);
  }
}

const locationInput = z.object({
  path: z.string(),
  line: z.number().int().positive(),
  end_line: z.number().int().positive().nullable().optional(),
  side: z.enum(["NEW", "OLD"]).optional().describe('Default "NEW"'),
});

server.registerTool(
  "create_issue",
  {
    description:
      "File one finding as an issue, pointing at one or more lines (or ranges) in the latest revision. One finding is one issue: if the same problem shows up in several places, list every place in `locations` instead of filing near-duplicates.",
    inputSchema: {
      review: z.string().describe("Review id or title"),
      severity: z.enum(["issue", "suggestion", "question", "nit"]),
      summary: z.string().describe("One line, shown in the issue list — a short imperative statement of the problem"),
      detail: z.string().describe("Markdown: what's wrong, why it matters here, and the concrete fix"),
      locations: z.array(locationInput).min(1),
      suggestion: z.string().nullable().optional().describe("Optional replacement code for the first location's range"),
      priority: z
        .number()
        .int()
        .nullable()
        .optional()
        .describe("Display rank, lower first. Usually left unset and assigned afterwards with order_issues"),
    },
  },
  (args) => run(() => daemon.createIssue(args)),
);

server.registerTool(
  "comment",
  {
    description: "Add a comment to an issue's discussion. Does not change its status — use resolve_issue to close it.",
    inputSchema: {
      review: z.string(),
      issue: z.string(),
      body: z.string(),
    },
  },
  (args) => run(() => daemon.addComment(args)),
);

server.registerTool(
  "edit_comment",
  {
    description:
      "Edit one of your own comments. Truncates every comment after it on the issue, since later replies may have responded to the old text.",
    inputSchema: {
      review: z.string(),
      issue: z.string(),
      comment: z.string(),
      body: z.string(),
    },
  },
  (args) => run(() => daemon.editComment(args)),
);

server.registerTool(
  "resolve_issue",
  {
    description:
      "Close an issue as resolved or won't-fix, with a resolution note. The note is shown in place of the discussion, so it must stand on its own: say what changed (and where), or why it won't be fixed. Calling it on a closed issue replaces the note.",
    inputSchema: {
      review: z.string(),
      issue: z.string(),
      status: z.enum(["resolved", "wontfix"]),
      resolution: z.string().describe("Markdown note — e.g. \"Guarded the fetch on (revision, path) in DiffFile.tsx; stale responses are dropped.\""),
    },
  },
  (args) => run(() => daemon.resolveIssue(args)),
);

server.registerTool(
  "reopen_issue",
  {
    description: "Reopen a resolved or won't-fix issue. Its resolution note is cleared.",
    inputSchema: {
      review: z.string(),
      issue: z.string(),
    },
  },
  (args) => run(() => daemon.reopenIssue(args)),
);

server.registerTool(
  "order_issues",
  {
    description:
      "Set the order issues are listed in, most important first. Listed issues are ranked in the given order; unlisted ones follow in their existing order. Call it after filing a batch of issues.",
    inputSchema: {
      review: z.string(),
      issues: z.array(z.string()).min(1).describe("Issue ids, most important first"),
    },
  },
  (args) => run(() => daemon.orderIssues(args)),
);

server.registerTool(
  "focus_issue",
  {
    description:
      "Declare the issue you're turning your attention to — the reviewer sees 'Claude is working' on it (instead of the passive 'Waiting on Claude'). Call it right before working an issue's feedback. Focus moves when you call this on another issue, and clears when you comment on, resolve, or acknowledge the focused issue.",
    inputSchema: {
      review: z.string(),
      issue: z.string(),
    },
  },
  (args) => run(() => daemon.focusIssue(args)),
);

server.registerTool(
  "acknowledge_issue",
  {
    description:
      "Clear an issue's 'awaiting Claude' flag without commenting — use when the user's latest comment warrants no response (e.g. a thanks or acknowledgement). Does not change the issue's status.",
    inputSchema: {
      review: z.string(),
      issue: z.string(),
    },
  },
  (args) => run(() => daemon.acknowledgeIssue(args)),
);

server.registerTool(
  "post_note",
  {
    description: "Post a review-level note not tied to any issue (progress ticker, summary, or directive).",
    inputSchema: {
      review: z.string(),
      kind: z.enum(["progress", "summary", "note"]),
      body: z.string(),
    },
  },
  async (args) => {
    try {
      const result = await daemon.postNote(args);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    } catch (err) {
      return toToolError(err);
    }
  },
);

server.registerTool(
  "close_review",
  {
    description: "Mark the review closed, optionally posting a closing summary.",
    inputSchema: {
      review: z.string(),
      summary: z
        .string()
        .optional()
        .describe("Optional Markdown closing summary. Omit it when the outcome is already recorded elsewhere (PR, ticket)."),
    },
  },
  async (args) => {
    try {
      const result = await daemon.closeReview(args);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    } catch (err) {
      return toToolError(err);
    }
  },
);

server.registerTool(
  "complete_review",
  {
    description:
      "Mark a review complete: reviewing is done and its changes are ready to land on the real branch. Use when the user says so in chat (the UI has its own button). Landing the changes, then close_review, is the next step.",
    inputSchema: {
      review: z.string(),
    },
  },
  async (args) => {
    try {
      const result = await daemon.completeReview(args);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    } catch (err) {
      return toToolError(err);
    }
  },
);

server.registerTool(
  "mark_reopened",
  {
    description:
      "Mark a review reopened, the alternative to complete_review: reviewing is done, but the changes need more work and will get a new review once they're made. Use when the user says so in chat (the UI has its own button). Closing it out is the next step: the change isn't approved, but fixes made during the review still get staged on the real branch as for a complete review; make sure the open issues record what needs to change, then close_review with a summary of what's outstanding. Not the same as reopen_review, which returns a review to open.",
    inputSchema: {
      review: z.string(),
    },
  },
  async (args) => {
    try {
      const result = await daemon.markReopened(args);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    } catch (err) {
      return toToolError(err);
    }
  },
);

server.registerTool(
  "reopen_review",
  {
    description: "Explicitly return a complete, reopened or closed review to open (in review) without submitting a new revision.",
    inputSchema: {
      review: z.string(),
    },
  },
  async (args) => {
    try {
      const result = await daemon.reopenReview(args);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    } catch (err) {
      return toToolError(err);
    }
  },
);

server.registerTool(
  "submit_revision",
  {
    description:
      "Capture a new immutable revision and re-anchor every issue's locations. Check the `outdated` list in the result — those issues can no longer be found in the code and need re-inspection.",
    inputSchema: {
      review: z.string(),
      message: z.string().describe("e.g. \"Fixes for t-4, t-7\""),
      base: z.string().optional().describe("Defaults to the previous revision's base"),
      head: z.string().optional().describe("Defaults to the previous revision's head"),
      paths: z.array(z.string()).optional().describe("Defaults to the previous revision's paths"),
    },
  },
  async (args) => {
    try {
      const result = await daemon.submitRevision(args);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    } catch (err) {
      return toToolError(err);
    }
  },
);

server.registerTool(
  "wait_for_activity",
  {
    description:
      "Long-polls for user-actor activity on a review past a cursor. Returns immediately if events already exist past `after`; otherwise waits for one to arrive or times out. On timeout, just call again — the empty-timeout / re-call loop is the idle state of an interactive session.",
    inputSchema: {
      review: z.string(),
      after: z.number().int().nonnegative().describe("Event seq cursor — pass the review's lastSeq from the previous call"),
      timeout_seconds: z.number().int().positive().optional().describe("Default 90, capped at 100"),
    },
  },
  async (args) => {
    try {
      const result = await daemon.waitForActivity(args);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    } catch (err) {
      return toToolError(err);
    }
  },
);

// Heartbeat while this session is connected so the UI can show "Claude is
// working" vs "no session running" (see daemon waiters.isOnline). unref() so
// it never keeps the process alive on its own.
void daemon.heartbeat();
setInterval(() => void daemon.heartbeat(), 5000).unref();

const transport = new StdioServerTransport();
await server.connect(transport);
