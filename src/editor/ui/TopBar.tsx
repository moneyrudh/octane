// The bar across the top: the app's name, the scene's name and menu, and undo.

import { useEditor, useEditorState } from "../hooks";
import { IconButton } from "./buttons";
import { NAME_FIELD, TextField } from "./fields";
import { importFromDisk } from "./files";
import { ImportIcon, Logo, MoreIcon, RedoIcon, SunIcon, UndoIcon } from "./icons";
import { MOD, SHIFT } from "./keys";
import { MenuButton } from "./Menu";

export function TopBar() {
  const editor = useEditor();
  const name = useEditorState((state) => state.scene.name);
  const undoLabel = useEditorState((state) => state.undoLabel);
  const redoLabel = useEditorState((state) => state.redoLabel);

  return (
    <header className="flex shrink-0 items-center gap-2.5 border-b border-line bg-panel px-3 py-[9px]">
      <span className="flex items-center gap-[7px]">
        <Logo />
        <span className="font-display text-[19px]/none font-bold tracking-[-0.01em]">octane</span>
      </span>
      <span className="flex min-w-0 items-center gap-1">
        <TextField label="Scene name" value={name} onCommit={(value) => editor.renameScene(value)} className={`${NAME_FIELD} max-w-100 min-w-10 bg-transparent field-sizing-content text-[13.5px]/[1.2] font-semibold focus:bg-inset`} />
        <MenuButton
          label="Scene menu"
          className="inline-flex shrink-0 items-center justify-center rounded-[9px] p-[7px] text-dim transition-colors hover:bg-inset hover:text-ink aria-expanded:bg-inset aria-expanded:text-ink"
          entries={[
            {
              label: "New scene",
              icon: <SunIcon />,
              onSelect: () => {
                editor.newScene();
                editor.notify("Started a new scene. Undo brings the old one back.");
              },
            },
            { label: "Import model…", icon: <ImportIcon />, onSelect: () => void importFromDisk(editor) },
          ]}
        >
          <MoreIcon />
        </MenuButton>
      </span>

      <div className="flex-1" />
      <IconButton label={undoLabel ? `Undo ${undoLabel}` : "Undo"} keys={`${MOD}Z`} align="end" disabled={!undoLabel} onClick={() => editor.undo()}>
        <UndoIcon />
      </IconButton>
      <IconButton label={redoLabel ? `Redo ${redoLabel}` : "Redo"} keys={`${SHIFT}${MOD}Z`} align="end" disabled={!redoLabel} onClick={() => editor.redo()}>
        <RedoIcon />
      </IconButton>
    </header>
  );
}
