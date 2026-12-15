// The editor's layout: a bar on top, the scene list and assets on the left, the 3D view in
// the middle with the Add shelf under it, and the inspector and the agent on the right.

import { useEffect } from "react";
import { useEditor, usePlay } from "./hooks";
import { AgentPanel } from "./ui/AgentPanel";
import { Assets } from "./ui/Assets";
import { carriesFiles } from "./ui/files";
import { Inspector } from "./ui/Inspector";
import { SceneTree } from "./ui/SceneTree";
import { ScriptEditor } from "./ui/ScriptEditor";
import { Shelf } from "./ui/Shelf";
import { useShortcuts } from "./ui/shortcuts";
import { TopBar } from "./ui/TopBar";
import { ViewportPanel } from "./ui/ViewportPanel";

export function App() {
  const editor = useEditor();
  useShortcuts(editor, usePlay());

  // A file dropped anywhere outside the viewport is imported too. Left to itself, the
  // browser would leave the editor and open the file.
  useEffect(() => {
    const onDragOver = (event: DragEvent) => {
      if (carriesFiles(event.dataTransfer)) event.preventDefault();
    };
    const onDrop = (event: DragEvent) => {
      if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      void editor.importFiles([...(event.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [editor]);

  return (
    <div className="flex h-full flex-col">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[216px] shrink-0 flex-col border-r border-line bg-panel">
          <SceneTree />
          <Assets />
        </aside>
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
            <ViewportPanel />
          </div>
          <Shelf />
        </main>
        <aside className="flex w-[300px] shrink-0 flex-col border-l border-line bg-panel">
          {/* The inspector takes what it needs, up to a little over half; the agent always keeps the rest. */}
          <div className="max-h-[55%] shrink-0 overflow-y-auto">
            <Inspector />
          </div>
          <AgentPanel />
        </aside>
      </div>
      <ScriptEditor />
    </div>
  );
}
