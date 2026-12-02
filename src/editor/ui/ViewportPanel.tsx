// The 3D view, as a React component. All the drawing and interaction is the engine's
// `Viewport`; this file creates it, feeds it the editor's state, and passes what the user
// does in it back to the editor. Files and assets dropped here land where they are dropped.

import { useEffect, useRef, useState, type DragEvent } from "react";
import type { GizmoMode } from "../../engine/render/gizmo";
import { Viewport } from "../../engine/render/Viewport";
import { useEditor } from "../hooks";
import type { Tool } from "../store";
import { ASSET_DRAG, carriesFiles } from "./files";
import { Toast } from "./Toast";

const MODES: Record<Tool, GizmoMode | null> = { select: null, move: "translate", rotate: "rotate", scale: "scale" };

let webgl: boolean | undefined;

/** Asks once whether this browser can draw in 3D at all. */
function hasWebGL(): boolean {
  if (webgl === undefined) {
    const context = document.createElement("canvas").getContext("webgl2");
    webgl = context !== null;
    context?.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return webgl;
}

export function ViewportPanel() {
  const editor = useEditor();
  const host = useRef<HTMLDivElement>(null);
  const viewport = useRef<Viewport | null>(null);
  const [supported] = useState(hasWebGL);
  const [dropping, setDropping] = useState(false);

  useEffect(() => {
    const element = host.current;
    if (!element || !supported) return;
    let view: Viewport;
    try {
      view = new Viewport(element, editor.library, {
        onPick: (id, extend) => editor.pick(id, extend),
        onTransformStart: () => editor.beginGesture(),
        onTransform: (edits) => editor.transform(edits),
        onTransformEnd: () => editor.endGesture(),
      });
    } catch {
      editor.notify("The 3D view could not start. Check that hardware acceleration is turned on in your browser.", "error");
      return;
    }
    // Straight from the store to the view, without a React render in between: during a drag
    // this runs on every pointer move.
    const show = () => {
      const { scene, selection, tool, space, snap } = editor.getState();
      view.update({ scene, selection, mode: MODES[tool], space, snap });
    };
    show();
    const stop = editor.subscribe(show);
    editor.attachView(view);
    viewport.current = view;
    return () => {
      stop();
      editor.attachView(undefined);
      viewport.current = null;
      view.dispose();
    };
  }, [editor, supported]);

  const wanted = (event: DragEvent) => carriesFiles(event.dataTransfer) || event.dataTransfer.types.includes(ASSET_DRAG);

  return (
    <div
      ref={host}
      className="absolute inset-0 overflow-hidden bg-bg"
      onDragOver={(event) => {
        if (!wanted(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        if (!wanted(event)) return;
        event.preventDefault();
        setDropping(false);
        const at = viewport.current?.groundPoint(event.clientX, event.clientY);
        const asset = event.dataTransfer.getData(ASSET_DRAG);
        if (asset) editor.placeAsset(asset, at);
        else void editor.importFiles([...event.dataTransfer.files], at);
      }}
    >
      {!supported && (
        <div className="absolute inset-0 flex items-center justify-center p-8 text-center text-dim">
          <p className="max-w-xs">This browser cannot show 3D graphics. Turn on hardware acceleration, or try another browser.</p>
        </div>
      )}
      {dropping && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-lg border border-dashed border-accent/70 bg-accent/5">
          <span className="rounded-md bg-raised px-3 py-1.5 shadow-lg ring-1 ring-line">Drop to place in the scene</span>
        </div>
      )}
      <Toast />
    </div>
  );
}
