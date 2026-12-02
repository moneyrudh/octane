// The one-line message near the bottom of the viewport: what went wrong, or what just happened.

import { useEffect } from "react";
import { useEditor, useEditorState } from "../hooks";
import { CloseIcon } from "./icons";

export function Toast() {
  const editor = useEditor();
  const notice = useEditorState((state) => state.notice);

  useEffect(() => {
    if (!notice) return;
    // An error is worth reading in full; a confirmation only needs a glance.
    const timer = setTimeout(() => editor.dismissNotice(), notice.kind === "error" ? 8000 : 3500);
    return () => clearTimeout(timer);
  }, [editor, notice]);

  if (!notice) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-14 z-30 flex justify-center px-4">
      <div
        role={notice.kind === "error" ? "alert" : "status"}
        className="pointer-events-auto flex max-w-lg items-start gap-2 rounded-[10px] border border-line bg-panel py-2 pr-1.5 pl-3 font-semibold shadow-lift"
      >
        <span className={`mt-[5px] size-1.5 shrink-0 rounded-full ${notice.kind === "error" ? "bg-danger" : "bg-accent"}`} />
        <span className="select-text">{notice.text}</span>
        <button type="button" aria-label="Dismiss" onClick={() => editor.dismissNotice()} className="rounded p-0.5 text-dim hover:bg-inset hover:text-ink">
          <CloseIcon size={14} />
        </button>
      </div>
    </div>
  );
}
