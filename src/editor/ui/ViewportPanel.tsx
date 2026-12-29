// The 3D view, as a React component. All the drawing and interaction is the engine's
// `Viewport`; this file creates it, feeds it the editor's state, and passes what the user
// does in it back to the editor. Files and assets dropped here land where they are dropped.
// The tools, and the options for how they behave, float over the view.

import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { SNAP, type GizmoMode } from "../../engine/render/gizmo";
import type { Hold } from "../../engine/render/hold";
import { Viewport } from "../../engine/render/Viewport";
import type { Scene } from "../../engine/scene/doc";
import { useEditor, useEditorState, usePlay, usePlayState } from "../hooks";
import type { Preview, Tool } from "../store";
import { WORDS } from "../words";
import { BUTTON, BUTTON_BASE, BUTTON_MAIN, Key, SEGMENT, SEGMENTS, Tip } from "./buttons";
import { ASSET_DRAG, carriesFiles } from "./files";
import { CursorIcon, GridIcon, MouseIcon, MoveIcon, PlayIcon, RotateIcon, ScaleIcon } from "./icons";
import { Toast } from "./Toast";

const MODES: Record<Tool, GizmoMode | null> = { select: null, move: "translate", rotate: "rotate", scale: "scale" };

const TOOLS: readonly { tool: Tool; keys: string; icon: ReactNode }[] = [
  { tool: "select", keys: "Q", icon: <CursorIcon /> },
  { tool: "move", keys: "W", icon: <MoveIcon /> },
  { tool: "rotate", keys: "E", icon: <RotateIcon /> },
  { tool: "scale", keys: "R", icon: <ScaleIcon /> },
];

/** The step each tool snaps to, as shown on the Snap button. Selecting has nothing to snap. */
const STEPS: Record<Tool, string | undefined> = { select: undefined, move: String(SNAP.translate), rotate: `${SNAP.rotateDegrees}°`, scale: String(SNAP.scale) };

/** What the agent holds, for the view: the nodes it has touched this turn, and the previews of what it is writing. */
function holds(locks: ReadonlySet<string>, preview: Preview | undefined): ReadonlyMap<string, Hold> {
  const held = new Map<string, Hold>();
  for (const id of locks) held.set(id, { preview: false });
  for (const id of preview?.tops ?? []) held.set(id, { preview: true });
  return held;
}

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
  const playing = usePlayState((state) => state.phase !== "stopped");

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
    // What the view last drew. A change is shown with its effect only if the view saw what
    // came before it: a scene the view meets for the first time is simply there.
    let last: { scene: Scene; preview: Preview | undefined; locks: ReadonlySet<string>; held: ReadonlyMap<string, Hold> } | undefined;
    const show = () => {
      const { scene, selection, tool, space, snap, touch, preview, locks } = editor.getState();
      // A change to the document is shown as that change calls for. A change to the previews
      // alone, which are not in the document, always gets the full effect: one more object
      // the agent has written grows in, and previews of a call that failed shrink away.
      const effect = scene !== last?.scene ? (touch && touch.before === last?.scene ? touch.style : "none") : preview !== last?.preview ? "clear" : "none";
      const held = last && locks === last.locks && preview?.ids === last.preview?.ids ? last.held : holds(locks, preview);
      // The agent's objects are locked to the user, so they get no handles to drag.
      const mode = selection.some((id) => editor.isLocked(id)) ? null : MODES[tool];
      view.update({ scene: preview?.scene ?? scene, selection, mode, space, snap, effect, skip: touch && scene !== last?.scene ? new Set(touch.landed) : undefined, held });
      last = { scene, preview, locks, held };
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
      className="@container absolute inset-0"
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
      {/* The engine draws into this and nothing else is put inside it. */}
      <div ref={host} className="absolute inset-0 overflow-hidden bg-bg" />
      {!supported && (
        <div className="absolute inset-0 flex items-center justify-center p-8 text-center text-dim">
          <p className="max-w-xs">This browser cannot show 3D graphics. Turn on hardware acceleration, or try another browser.</p>
        </div>
      )}
      {playing ? (
        <GameOverlay />
      ) : (
        <>
          <Tools />
          <div className="pointer-events-none absolute inset-x-3 bottom-2.5 z-10 flex flex-wrap items-center justify-between gap-2">
            <Hint />
            <Options />
          </div>
        </>
      )}
      {dropping && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-[14px] border border-dashed border-accent bg-accent/5">
          <span className="rounded-[10px] border border-line bg-panel px-3 py-2 font-semibold shadow-lift">Drop to place in the scene</span>
        </div>
      )}
      <Toast />
    </div>
  );
}

/** What the game puts on the screen: its lines in a corner, its words in the middle, and how to leave. */
function GameOverlay() {
  const play = usePlay();
  const phase = usePlayState((state) => state.phase);
  const hud = usePlayState((state) => state.hud);
  const outcome = usePlayState((state) => state.outcome);
  const over = outcome !== "running";
  return (
    <div className="pointer-events-none absolute inset-0 z-10 rounded-[2px] ring-2 ring-accent/70 ring-inset">
      {hud.lines.length > 0 && (
        <dl className="absolute top-3 left-3 flex flex-col gap-1 rounded-[11px] border border-line bg-panel/90 px-3 py-2 text-[13.5px]/[1.2] font-semibold shadow-lift">
          {hud.lines.map(([label, value]) => (
            <div key={label} className="flex items-baseline gap-2">
              <dt className="text-dim">{label}</dt>
              <dd className="font-mono text-[13px]">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {(hud.message !== null || phase === "starting") && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6">
          <p className="max-w-[80%] rounded-[14px] border border-line bg-panel/90 px-5 py-3 text-center font-display text-[26px]/[1.15] font-bold shadow-lift">{hud.message ?? "Starting…"}</p>
          {over && (
            <div className="pointer-events-auto flex gap-2">
              <button
                type="button"
                className={BUTTON_MAIN}
                onClick={() => {
                  play.stop();
                  void play.start();
                }}
              >
                <PlayIcon size={13} />
                {WORDS.play.again}
              </button>
              <button type="button" className={`${BUTTON} px-3.5 py-[7px]`} onClick={() => play.stop()}>
                Back to editing
              </button>
            </div>
          )}
        </div>
      )}
      <p className="absolute bottom-2.5 left-3 flex items-center gap-[7px] rounded-full border border-line bg-chip px-3 py-1.5 text-[12.5px]/[1.25] font-semibold text-dim">
        Playing. The keys go to the game. <Key>Esc</Key> stops it.
      </p>
    </div>
  );
}

/** Which tool is in hand. On a narrow view the names go first, then the keys, and the icons stay. */
function Tools() {
  const editor = useEditor();
  const tool = useEditorState((state) => state.tool);
  return (
    <div role="group" aria-label="Tools" className={`${SEGMENTS} absolute top-2.5 left-3 z-10 inline-flex max-w-[calc(100%-24px)] shadow-lift`}>
      {TOOLS.map((entry) => (
        <button
          key={entry.tool}
          type="button"
          title={`${WORDS.tools[entry.tool]} (${entry.keys})`}
          aria-label={WORDS.tools[entry.tool]}
          aria-pressed={tool === entry.tool}
          onClick={() => editor.setTool(entry.tool)}
          className={`${SEGMENT} px-[9px] py-1.5`}
        >
          {entry.icon}
          <span className="hidden @sm:inline">{WORDS.tools[entry.tool]}</span>
          <Key className="hidden @lg:inline">{entry.keys}</Key>
        </button>
      ))}
    </div>
  );
}

/** What to do with the tool in hand. */
function Hint() {
  const tool = useEditorState((state) => state.tool);
  const selected = useEditorState((state) => state.selection.length > 0);
  return (
    <p className="pointer-events-auto flex min-w-0 items-center gap-[7px] rounded-full border border-line bg-chip px-3 py-1.5 text-[12.5px]/[1.25] font-semibold text-dim">
      <MouseIcon size={15} />
      {selected ? WORDS.hints.tools[tool] : WORDS.hints.nothing}
    </p>
  );
}

/** How the tools behave: which way their handles point, and whether a drag moves in steps. */
function Options() {
  const editor = useEditor();
  const tool = useEditorState((state) => state.tool);
  const space = useEditorState((state) => state.space);
  const snap = useEditorState((state) => state.snap);
  const step = STEPS[tool];
  return (
    <div className="pointer-events-auto ml-auto flex items-center gap-1.5">
      <div role="group" aria-label="Handle direction" className={`${SEGMENTS} inline-flex`}>
        <Tip text="Handles follow the world" above>
          <button type="button" aria-pressed={space === "world"} onClick={() => editor.setSpace("world")} className={`${SEGMENT} px-[9px] py-[5px]`}>
            {WORDS.space.world}
          </button>
        </Tip>
        <Tip text="Handles follow the object" above>
          <button type="button" aria-pressed={space === "local"} onClick={() => editor.setSpace("local")} className={`${SEGMENT} px-[9px] py-[5px]`}>
            {WORDS.space.local}
          </button>
        </Tip>
      </div>
      <Tip text={`Move in steps of ${SNAP.translate}, turn in steps of ${SNAP.rotateDegrees}°, scale in steps of ${SNAP.scale}`} above align="end">
        <button type="button" aria-pressed={snap} onClick={() => editor.setSnap(!snap)} className={`${BUTTON_BASE} rounded-[11px] px-2.5 py-[7px]`}>
          <GridIcon size={15} />
          {WORDS.snap}
          {step && <b className="font-mono text-[11.5px]/none font-medium">{step}</b>}
        </button>
      </Tip>
    </div>
  );
}
