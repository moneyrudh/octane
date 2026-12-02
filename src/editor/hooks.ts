// How React components reach the editor: one `Editor` for the whole app, handed down through
// context, and a hook that re-renders a component only when the part of the state it reads
// has changed.

import { createContext, useContext, useSyncExternalStore } from "react";
import type { Editor, EditorState } from "./store";

export const EditorContext = createContext<Editor | null>(null);

export function useEditor(): Editor {
  const editor = useContext(EditorContext);
  if (!editor) throw new Error("useEditor needs an <EditorContext> above it");
  return editor;
}

/**
 * Reads from the editor's state. `select` must return something that is the same object
 * until it really changes, such as a field of the state: a fresh array or object on every
 * call would re-render forever.
 */
export function useEditorState<T>(select: (state: EditorState) => T): T {
  const editor = useEditor();
  return useSyncExternalStore(editor.subscribe, () => select(editor.getState()));
}

/** Re-renders when an imported model finishes loading or fails to. */
export function useLibraryVersion(): number {
  const { library } = useEditor();
  return useSyncExternalStore(
    (onChange) => library.subscribe(onChange),
    () => library.version,
  );
}
