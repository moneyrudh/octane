// Where the app starts: open the saved project and conversation, start saving changes, and show the editor.

// The typefaces ship with the app, so it makes no request to a font service and works offline.
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/figtree";
import "@fontsource-variable/jetbrains-mono";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { makeBuilder } from "../engine/model/builder";
import { sandboxRunner } from "../engine/model/sandbox";
import { App } from "./App";
import { SettingsStore } from "./agent/settings";
import { AgentContext, EditorContext } from "./hooks";
import "./index.css";
import { autosave, autosaveSession, openProject, openSession } from "./project";
import { openBrowserStorage } from "./storage";

async function start(): Promise<void> {
  // Without storage the editor still works; `openProject` tells the user nothing will be saved.
  const storage = await openBrowserStorage().catch(() => undefined);
  // Model programs run in a sandbox: see engine/model/sandbox.ts.
  const editor = await openProject(storage, undefined, makeBuilder(sandboxRunner()));
  const settings = new SettingsStore();
  const session = await openSession(editor, storage, { providers: settings.providers });

  if (storage) {
    const saving = [autosave(editor, storage), autosaveSession(session, storage)];
    const flush = () => saving.forEach((each) => void each.flush());
    // The last chances to save before a tab is closed or put away.
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flush();
    });
  }

  // For poking at the editor from the browser's console while developing.
  if (import.meta.env.DEV) Object.assign(window, { octane: editor, octaneAgent: session });

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <EditorContext value={editor}>
        <AgentContext value={{ session, settings }}>
          <App />
        </AgentContext>
      </EditorContext>
    </StrictMode>,
  );
}

void start();
