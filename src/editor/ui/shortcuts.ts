// The editor's keyboard shortcuts. They are listed for the user in the inspector, and next
// to each button in its tooltip.

import { useEffect } from "react";
import type { PlaySession } from "../play";
import type { Editor, Tool } from "../store";
import { isTyping } from "./keys";

const TOOLS: Record<string, Tool> = { q: "select", w: "move", e: "rotate", r: "scale" };

export function useShortcuts(editor: Editor, play: PlaySession): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTyping(event.target)) return;
      const key = event.key.toLowerCase();
      const mod = event.metaKey || event.ctrlKey;

      if (mod) {
        if (key === "z" && event.shiftKey) editor.redo();
        else if (key === "z") editor.undo();
        else if (key === "y") editor.redo();
        else if (event.repeat) return;
        // Stopping is Escape, which the game takes itself while it has the keys.
        else if (key === "enter") void play.start();
        else if (key === "d") editor.duplicateSelection();
        else if (key === "a") editor.selectAll();
        else return;
      } else {
        // With Alt held these are the browser's or the system's keys, not ours.
        if (event.altKey || event.repeat) return;
        const tool = TOOLS[key];
        if (tool) editor.setTool(tool);
        else if (key === "f") editor.focusSelection();
        else if (key === "delete" || key === "backspace") editor.deleteSelection();
        else if (key === "escape") editor.select([]);
        else return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editor, play]);
}
