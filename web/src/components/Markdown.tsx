import { createContext, useContext, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";

// Issue references: agents naturally mention issues by id ("t-3", the
// stored form) or number ("#3", the displayed form) in details, comments and
// notes. Both become "#3" links that take the reader to the issue — the
// review view supplies the navigation via this context (a stable value, so it
// doesn't defeat render isolation).
export interface IssueRefHandler {
  open: (issueId: string) => void;
  summaryFor: (issueId: string) => string | undefined;
}
export const IssueRefContext = createContext<IssueRefHandler | null>(null);

const ISSUE_REF_SPLIT = /(\bt-\d+\b|(?<![\w#&])#\d+\b)/;
const ISSUE_REF_EXACT = /^(t-|#)\d+$/;
const toIssueId = (ref: string) => (ref.startsWith("#") ? `t-${ref.slice(1)}` : ref);

function IssueRefLink({ refText }: { refText: string }) {
  const refs = useContext(IssueRefContext);
  const id = toIssueId(refText);
  const summary = refs?.summaryFor(id);
  if (!refs || !summary) return <>{refText}</>; // unknown issue (or no review context): leave as text
  return (
    <a
      href={`#${id}`}
      className="issue-ref"
      title={summary}
      onClick={(e) => {
        e.preventDefault();
        refs.open(id);
      }}
    >
      #{id.slice(2)}
    </a>
  );
}

// Linkifies issue references in a plain string — for non-Markdown spots like
// the progress ticker.
export function IssueRefText({ children }: { children: string }) {
  return (
    <>
      {children.split(ISSUE_REF_SPLIT).map((part, i) =>
        ISSUE_REF_EXACT.test(part) ? <IssueRefLink key={i} refText={part} /> : <span key={i}>{part}</span>,
      )}
    </>
  );
}

interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdastNode[];
}

// remark plugin: split text nodes on issue references and emit link nodes
// with an "#issue:" pseudo-href, resolved by the `a` component override below.
// Text inside code/inlineCode lives on `value` of childless nodes, so code
// stays literal; text already inside a link is left alone.
function remarkIssueRefs() {
  return (tree: MdastNode) => {
    visit(tree);
  };
}

function visit(node: MdastNode) {
  if (!node.children) return;
  if (node.type === "link" || node.type === "linkReference") return;
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    if (child.type === "text" && child.value && ISSUE_REF_SPLIT.test(child.value)) {
      const parts: MdastNode[] = child.value
        .split(ISSUE_REF_SPLIT)
        .filter((s) => s.length > 0)
        .map((s) =>
          ISSUE_REF_EXACT.test(s)
            ? { type: "link", url: `#issue:${s}`, children: [{ type: "text", value: s }] }
            : { type: "text", value: s },
        );
      node.children.splice(i, 1, ...parts);
      i += parts.length - 1;
    } else {
      visit(child);
    }
  }
}

// Renders issue text (details, comments, resolutions, notes) as Markdown. react-markdown produces React elements
// (no dangerouslySetInnerHTML) and ignores raw HTML by default, so untrusted
// comment bodies can't inject markup; remark-gfm adds tables/strikethrough/
// task-lists/autolinks, remark-breaks keeps single newlines as line breaks.
export function Markdown({ children }: { children: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks, remarkIssueRefs]}
        components={{
          a: ({ href, children: kids, ...rest }) => {
            if (href?.startsWith("#issue:")) {
              return <IssueRefLink refText={href.slice("#issue:".length)} />;
            }
            return (
              <a href={href} {...rest}>
                {kids as ReactNode}
              </a>
            );
          },
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
