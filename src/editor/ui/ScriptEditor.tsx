// Where a script is read and written by hand: a plain text box over the editor. The agent
// writes most scripts; this is for looking at what it wrote and changing a number or a line.
//
// Which script is open is a small store of its own, so that anything on the screen (the
// Assets list, the inspector) can open one.

import { useEffect, useState, useSyncExternalStore } from "react";
import { findAsset } from "../../engine/scene/doc";
import { useEditor, useEditorState, usePlay } from "../hooks";
import { WORDS } from "../words";
import { BUTTON, BUTTON_MAIN, IconButton } from "./buttons";
import { NAME_FIELD, TextField } from "./fields";
import { CloseIcon, CodeIcon } from "./icons";
import { MOD } from "./keys";

let open: string | undefined;
const listeners = new Set<() => void>();

/** Opens a script for editing, by its asset ID, or closes the editor with `undefined`. */
export function openScript(assetId: string | undefined): void {
  open = assetId;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function ScriptEditor() {
  const id = useSyncExternalStore(subscribe, () => open);
  const asset = useEditorState((state) => (id === undefined ? undefined : findAsset(state.scene, id)));
  // The key starts the text box afresh for each script, and if the agent rewrites the one that is open.
  if (id === undefined || asset?.type !== "script") return null;
  return <Sheet key={`${id}:${asset.code.length}:${asset.code.slice(0, 40)}`} id={id} name={asset.name} saved={asset.code} />;
}

function Sheet({ id, name, saved }: { id: string; name: string; saved: string }) {
  const editor = useEditor();
  const play = usePlay();
  const [code, setCode] = useState(saved);
  const [mistake, setMistake] = useState<string>();
  const changed = code !== saved;

  const save = () => {
    if (code.trim() === "") return;
    // A script with a mistake in it is still saved: it may be half written. The mistake is shown.
    void play.check(code).then(setMistake);
    if (changed) editor.updateAsset(id, { code });
  };
  const close = () => openScript(undefined);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") openScript(undefined);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-6" onPointerDown={(event) => event.target === event.currentTarget && close()}>
      <section role="dialog" aria-label={`${WORDS.script} ${name}`} className="flex h-[min(640px,100%)] w-[min(760px,100%)] flex-col rounded-[14px] border border-line bg-panel shadow-lift">
        <header className="flex shrink-0 items-center gap-2 border-b border-line py-2 pr-2 pl-3.5">
          <span className="text-dim">
            <CodeIcon />
          </span>
          <TextField label="Script name" value={name} onCommit={(value) => value.trim() !== "" && editor.updateAsset(id, { name: value.trim().slice(0, 100) })} className={`${NAME_FIELD} min-w-0 flex-1 bg-transparent font-display text-[15px]/[1.2] font-bold focus:bg-inset`} />
          <IconButton label="Close" keys="Esc" align="end" onClick={close}>
            <CloseIcon />
          </IconButton>
        </header>
        <textarea
          aria-label="Script code"
          autoFocus
          spellCheck={false}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              save();
            } else if (event.key === "Tab") {
              // Two spaces, where the browser would move on to the next button.
              event.preventDefault();
              const box = event.currentTarget;
              const at = box.selectionStart;
              setCode(`${code.slice(0, at)}  ${code.slice(box.selectionEnd)}`);
              requestAnimationFrame(() => box.setSelectionRange(at + 2, at + 2));
            }
          }}
          className="min-h-0 flex-1 resize-none bg-bg px-4 py-3 font-mono text-[12.5px]/[1.6] text-ink outline-none"
        />
        <footer className="flex shrink-0 items-center gap-2 border-t border-line px-3.5 py-2.5">
          <p className={`min-w-0 flex-1 truncate text-[12.5px] ${mistake ? "text-danger" : "text-dim"}`} title={mistake}>
            {mistake ?? (changed ? "Not saved yet." : "Saved. Press Play to try it.")}
          </p>
          <button type="button" className={`${BUTTON} px-3 py-[7px]`} onClick={close}>
            Close
          </button>
          <button type="button" className={BUTTON_MAIN} disabled={!changed} onClick={save} title={`Save (${MOD}S)`}>
            Save
          </button>
        </footer>
      </section>
    </div>
  );
}
