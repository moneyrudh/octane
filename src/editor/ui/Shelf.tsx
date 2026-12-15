// The shelf under the 3D view: one tile for each thing that can be added to the scene.
// A click puts one in the middle of the view.

import type { ReactNode } from "react";
import { useEditor } from "../hooks";
import { LIGHT_COLORS, SHAPE_COLORS } from "../palette";
import { WORDS } from "../words";
import { HEADING } from "./buttons";
import { importFromDisk } from "./files";
import { CameraIcon, GroupIcon, ImportIcon, SunIcon } from "./icons";
import { SHAPE_ORDER } from "./nodes";
import { Thumb } from "./thumbs";

const TILE =
  "flex min-h-[62px] shrink-0 flex-col items-center justify-center gap-[5px] rounded-[10px] border pt-2 pb-[7px] text-[12px]/none transition-colors active:translate-y-px";

export function Shelf() {
  const editor = useEditor();
  return (
    <section className="flex shrink-0 flex-col gap-2 border-t border-line bg-panel px-3 pt-2.5 pb-3">
      <h2 className={HEADING}>{WORDS.panels.add}</h2>
      {/* One row, which scrolls sideways when the view is too narrow for it. The padding leaves room for a focus ring. */}
      <div className="-m-1 flex gap-1.5 overflow-x-auto p-1 [scrollbar-width:none]">
        {SHAPE_ORDER.map((shape) => (
          <Tile key={shape} label={WORDS.shapes[shape]} onClick={() => editor.addPrimitive(shape)}>
            <Thumb shape={shape} color={SHAPE_COLORS[shape]} />
          </Tile>
        ))}
        <Tile label={WORDS.lights.directional} onClick={() => editor.addLight("directional")}>
          <Picture color={LIGHT_COLORS.directional}>
            <SunIcon size={24} />
          </Picture>
        </Tile>
        <Tile label={WORDS.lights.point} onClick={() => editor.addLight("point")}>
          <Thumb shape="sphere" color={LIGHT_COLORS.point} glow />
        </Tile>
        <Tile label={WORDS.group} onClick={() => editor.addEmpty()}>
          <Picture>
            <GroupIcon size={22} />
          </Picture>
        </Tile>
        <Tile label={WORDS.camera} onClick={() => editor.addCamera()}>
          <Picture>
            <CameraIcon size={22} />
          </Picture>
        </Tile>
        <button type="button" onClick={() => void importFromDisk(editor)} className={`${TILE} border-dashed border-edge px-3 font-medium text-dim hover:bg-inset hover:text-ink`}>
          <Picture>
            <ImportIcon size={20} />
          </Picture>
          Import model
        </button>
      </div>
    </section>
  );
}

function Tile({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={`${TILE} w-[68px] border-transparent bg-inset px-0.5 font-semibold hover:border-edge hover:bg-hover`}>
      {children}
      {label}
    </button>
  );
}

/** An icon in the space a shape's picture takes, so every tile's label sits on the same line. */
function Picture({ color, children }: { color?: string; children: ReactNode }) {
  return (
    <span className="flex h-7 w-8 items-center justify-center" style={{ color }}>
      {children}
    </span>
  );
}
