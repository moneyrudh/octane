// The bar across the top: the scene's name, what to add, which tool is in hand, and undo.

import type { ReactNode } from "react";
import { useEditor, useEditorState } from "../hooks";
import type { Tool } from "../store";
import { IconButton, Tip } from "./buttons";
import { TextField } from "./fields";
import { importFromDisk } from "./files";
import { BoxIcon, CursorIcon, GlobeIcon, ImportIcon, Logo, MagnetIcon, MoreIcon, MoveIcon, PlusIcon, RedoIcon, RotateIcon, ScaleIcon, SunIcon, UndoIcon } from "./icons";
import { MOD, SHIFT } from "./keys";
import { MenuButton } from "./Menu";
import { addEntries } from "./nodes";

const TOOLS: readonly { tool: Tool; label: string; keys: string; icon: ReactNode }[] = [
  { tool: "select", label: "Select", keys: "Q", icon: <CursorIcon /> },
  { tool: "move", label: "Move", keys: "W", icon: <MoveIcon /> },
  { tool: "rotate", label: "Rotate", keys: "E", icon: <RotateIcon /> },
  { tool: "scale", label: "Scale", keys: "R", icon: <ScaleIcon /> },
];

const TEXT_BUTTON = "flex h-7 items-center gap-1.5 rounded px-2 text-dim transition-colors hover:bg-hover hover:text-text";

export function Toolbar() {
  const editor = useEditor();
  const name = useEditorState((state) => state.scene.name);
  const tool = useEditorState((state) => state.tool);
  const space = useEditorState((state) => state.space);
  const snap = useEditorState((state) => state.snap);
  const undoLabel = useEditorState((state) => state.undoLabel);
  const redoLabel = useEditorState((state) => state.redoLabel);

  return (
    <header className="flex h-10 shrink-0 items-center gap-1 border-b border-line bg-panel px-2">
      <span className="px-1">
        <Logo size={18} />
      </span>
      <TextField
        label="Scene name"
        value={name}
        onCommit={(value) => editor.renameScene(value)}
        className="h-7 max-w-64 min-w-10 rounded bg-transparent px-1.5 font-medium field-sizing-content hover:bg-hover focus:bg-raised"
      />
      <MenuButton
        label="Scene menu"
        className="flex size-7 items-center justify-center rounded text-dim transition-colors hover:bg-hover hover:text-text"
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

      <Divider />
      <MenuButton label="Add to scene" className={TEXT_BUTTON} entries={addEntries(editor)}>
        <PlusIcon />
        Add
      </MenuButton>

      <Divider />
      {TOOLS.map((entry) => (
        <IconButton key={entry.tool} label={entry.label} keys={entry.keys} active={tool === entry.tool} onClick={() => editor.setTool(entry.tool)}>
          {entry.icon}
        </IconButton>
      ))}

      <Divider />
      <Tip text={space === "world" ? "Handles follow the scene's axes" : "Handles follow the object's own axes"}>
        <button type="button" className={`${TEXT_BUTTON} w-[74px]`} onClick={() => editor.setSpace(space === "world" ? "local" : "world")}>
          {space === "world" ? <GlobeIcon /> : <BoxIcon />}
          {space === "world" ? "World" : "Local"}
        </button>
      </Tip>
      <IconButton label="Snap to steps of 0.5 units, 15° and 0.1 scale" active={snap} onClick={() => editor.setSnap(!snap)}>
        <MagnetIcon />
      </IconButton>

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

function Divider() {
  return <span className="mx-1.5 h-4 w-px bg-line" />;
}
