// Where the app starts: open the saved project, start saving changes, and show the editor.

// The typefaces ship with the app, so it makes no request to a font service and works offline.
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/figtree";
import "@fontsource-variable/jetbrains-mono";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { EditorContext } from "./hooks";
import "./index.css";
import { autosave, openProject } from "./project";
import { openBrowserStorage } from "./storage";

async function start(): Promise<void> {
  // Without storage the editor still works; `openProject` tells the user nothing will be saved.
  const storage = await openBrowserStorage().catch(() => undefined);
  const editor = await openProject(storage);

  if (storage) {
    const saving = autosave(editor, storage);
    // The last chances to save before a tab is closed or put away.
    window.addEventListener("pagehide", () => void saving.flush());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void saving.flush();
    });
  }

  // For poking at the editor from the browser's console while developing.
  if (import.meta.env.DEV) Object.assign(window, { octane: editor });

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <EditorContext value={editor}>
        <App />
      </EditorContext>
    </StrictMode>,
  );
}

void start();
