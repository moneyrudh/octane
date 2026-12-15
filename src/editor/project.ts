// Opening the saved project when the editor starts, and saving it as it changes: the scene,
// and the conversation with the agent.
//
// The storage itself is behind an interface (IndexedDB in the browser, see storage.ts), so
// the rules here can be tested without a browser: what happens on a first visit, when the
// saved scene cannot be read, and when saving fails.

import { EventLog } from "../agent";
import type { ModelBuilder } from "../engine/model/builder";
import { AssetLibrary, MemoryAssetStorage, type AssetStorage, type ModelParser } from "../engine/render/assets";
import { parseScene, starterScene, type Scene } from "../engine/scene/doc";
import { AgentSession, type SessionOptions } from "./agent/session";
import { Editor } from "./store";

export interface ProjectStorage extends AssetStorage {
  /** The saved scene document, or undefined on a first visit. */
  loadScene(): Promise<unknown>;
  saveScene(scene: Scene): Promise<void>;
  /** Puts aside a saved scene that could not be read, so that saving the new one does not destroy it. */
  keepUnreadable(value: unknown): Promise<void>;
  /** The saved conversation with the agent, as the lines `EventLog.toJSONL` wrote, or undefined if there is none. */
  loadSession(): Promise<string | undefined>;
  saveSession(lines: string): Promise<void>;
}

/**
 * Builds the editor from what is in storage. Without storage, or on a first visit, it starts
 * from the starter scene. It never fails: a problem becomes a message in the editor.
 */
export async function openProject(storage?: ProjectStorage, parse?: ModelParser, builder?: ModelBuilder): Promise<Editor> {
  const library = new AssetLibrary(storage ?? new MemoryAssetStorage(), parse, builder);
  let scene = starterScene();
  let problem: string | undefined;

  if (storage) {
    try {
      const saved = await storage.loadScene();
      if (saved !== undefined) {
        try {
          scene = parseScene(saved);
        } catch {
          await storage.keepUnreadable(saved);
          problem = "The saved project could not be read, so this is a new one. The old one was kept aside in this browser's storage.";
        }
      }
    } catch {
      problem = "The saved project could not be loaded from this browser's storage.";
    }
  } else {
    problem = "This browser is not letting the editor store data, so this project will not be saved.";
  }

  const editor = new Editor(scene, library);
  library.subscribe((id) => {
    const error = library.error(id);
    if (error) editor.notify(error, "error");
  });
  library.load(Object.values(scene.assets));
  // Files of assets that were removed in an earlier visit. Kept until now so that the
  // removal could be undone; nothing can refer to them any more.
  if (!problem) void library.prune(new Set(Object.keys(scene.assets))).catch(() => undefined);
  if (problem) editor.notify(problem, "error");
  return editor;
}

export interface Autosave {
  /** Saves now if there is anything unsaved. */
  flush(): Promise<void>;
  stop(): void;
}

/**
 * Saves the scene shortly after it changes. While changes keep coming, as in a long drag, it
 * saves once per `delay`, so a crash loses at most that much.
 */
export function autosave(editor: Editor, storage: Pick<ProjectStorage, "saveScene">, delay = 500): Autosave {
  let saved = editor.getState().scene;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failing = false;

  const flush = async (): Promise<void> => {
    clearTimeout(timer);
    timer = undefined;
    const scene = editor.getState().scene;
    if (scene === saved) return;
    try {
      await storage.saveScene(scene);
      saved = scene;
      failing = false;
    } catch {
      // Say so once, not on every change.
      if (!failing) editor.notify("Could not save the project in this browser. Changes may be lost when the page closes.", "error");
      failing = true;
    }
  };

  const stopListening = editor.subscribe(() => {
    if (timer !== undefined || editor.getState().scene === saved) return;
    timer = setTimeout(() => void flush(), delay);
  });

  return {
    flush,
    stop: () => {
      stopListening();
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

/**
 * Opens the conversation with the agent that was saved with the project, or starts a new
 * one. A saved conversation that cannot be read is dropped: it is only a record, and the
 * scene it led to is saved separately.
 */
export async function openSession(editor: Editor, storage: Pick<ProjectStorage, "loadSession"> | undefined, options: SessionOptions): Promise<AgentSession> {
  let log: EventLog | undefined;
  try {
    const lines = await storage?.loadSession();
    if (lines) log = EventLog.fromJSONL(lines);
  } catch {
    log = undefined;
  }
  return new AgentSession(editor, { ...options, log });
}

/** Saves the conversation shortly after it changes, and once per `delay` while it keeps changing. */
export function autosaveSession(session: AgentSession, storage: Pick<ProjectStorage, "saveSession">, delay = 400): Autosave {
  let unsaved = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = async (): Promise<void> => {
    clearTimeout(timer);
    timer = undefined;
    if (!unsaved) return;
    unsaved = false;
    // Losing the record of a chat is not worth interrupting the user for, so a failure is silent. The scene has its own warning.
    await storage.saveSession(session.log.toJSONL()).catch(() => undefined);
  };

  const stopListening = session.onLog(() => {
    unsaved = true;
    timer ??= setTimeout(() => void flush(), delay);
  });

  return {
    flush,
    stop: () => {
      stopListening();
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
