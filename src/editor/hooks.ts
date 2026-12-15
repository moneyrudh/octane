// How React components reach the editor and the agent: one `Editor` and one conversation
// for the whole app, handed down through context, and hooks that re-render a component only
// when the part of the state it reads has changed.

import { createContext, useContext, useSyncExternalStore } from "react";
import type { AgentSession, AgentState } from "./agent/session";
import type { AgentSettings, SettingsStore } from "./agent/settings";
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

/** The conversation with the agent, and the settings for which model it talks to. */
export interface Agent {
  readonly session: AgentSession;
  readonly settings: SettingsStore;
}

export const AgentContext = createContext<Agent | null>(null);

export function useAgent(): Agent {
  const agent = useContext(AgentContext);
  if (!agent) throw new Error("useAgent needs an <AgentContext> above it");
  return agent;
}

/** Reads from the conversation's state. The same rule as `useEditorState` applies to `select`. */
export function useAgentState<T>(select: (state: AgentState) => T): T {
  const { session } = useAgent();
  return useSyncExternalStore(session.subscribe, () => select(session.getState()));
}

export function useAgentSettings(): AgentSettings {
  const { settings } = useAgent();
  return useSyncExternalStore(settings.subscribe, settings.get);
}
