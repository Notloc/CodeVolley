import { useEffect, useState } from "react";
import type { Anchor } from "./types.js";

// Opening a location in the user's own editor via its URL handler. The choice
// is a per-browser preference, so localStorage is the right home for it.

export type Editor = "vscode" | "cursor" | "idea" | "file";

export const EDITORS: { value: Editor; label: string }[] = [
  { value: "vscode", label: "VS Code" },
  { value: "cursor", label: "Cursor" },
  { value: "idea", label: "JetBrains" },
  { value: "file", label: "Default app" },
];

const KEY = "codevolley.editor";
const listeners = new Set<(e: Editor) => void>();

function read(): Editor {
  try {
    const v = localStorage.getItem(KEY);
    if (EDITORS.some((e) => e.value === v)) return v as Editor;
  } catch {
    // storage unavailable — fall through to the default
  }
  return "vscode";
}

export function setEditor(editor: Editor): void {
  try {
    localStorage.setItem(KEY, editor);
  } catch {
    // preference just won't persist
  }
  for (const l of listeners) l(editor);
}

export function useEditor(): Editor {
  const [editor, set] = useState(read);
  useEffect(() => {
    listeners.add(set);
    return () => {
      listeners.delete(set);
    };
  }, []);
  return editor;
}

export function editorUrl(editor: Editor, root: string, anchor: Anchor): string {
  const abs = `${root.replace(/\/$/, "")}/${anchor.path}`;
  switch (editor) {
    case "vscode":
      return `vscode://file${abs}:${anchor.line}:1`;
    case "cursor":
      return `cursor://file${abs}:${anchor.line}:1`;
    case "idea":
      return `idea://open?file=${encodeURIComponent(abs)}&line=${anchor.line}`;
    case "file":
      return `file://${abs}`;
  }
}
