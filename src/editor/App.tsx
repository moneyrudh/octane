// The editor's layout: a toolbar on top, the scene tree and assets on the left, the 3D view
// in the middle and the inspector on the right.

import { useEffect } from "react";
import { useEditor } from "./hooks";
import { Assets } from "./ui/Assets";
import { carriesFiles } from "./ui/files";
import { Inspector } from "./ui/Inspector";
import { SceneTree } from "./ui/SceneTree";
import { useShortcuts } from "./ui/shortcuts";
import { Toolbar } from "./ui/Toolbar";
import { ViewportPanel } from "./ui/ViewportPanel";

export function App() {
  const editor = useEditor();
  useShortcuts(editor);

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
      <Toolbar />
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-60 shrink-0 flex-col border-r border-line bg-panel">
          <SceneTree />
          <Assets />
        </aside>
        <main className="relative min-w-0 flex-1">
          <ViewportPanel />
        </main>
        <aside className="w-72 shrink-0 overflow-y-auto border-l border-line bg-panel">
          <Inspector />
        </aside>
      </div>
    </div>
  );
}
