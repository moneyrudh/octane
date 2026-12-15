// What the objects of the project share: models (files that were imported, and models the
// agent built) and scripts. Drag a model into the viewport, or double-click it, to place
// another copy in the scene. Double-click a script to read or change it.

import { useEditor, useEditorState, useLibraryVersion } from "../hooks";
import { WORDS } from "../words";
import { HEADING } from "./buttons";
import { ASSET_DRAG, formatSize, importFromDisk } from "./files";
import { CodeIcon, ModelIcon, TrashIcon } from "./icons";
import { openScript } from "./ScriptEditor";

export function Assets() {
  const editor = useEditor();
  const assets = useEditorState((state) => state.scene.assets);
  // Read so that the use counts follow the scene, and the error marks follow the loading.
  useEditorState((state) => state.scene.nodes);
  useLibraryVersion();
  const list = Object.values(assets);

  return (
    <div className="flex max-h-[45%] shrink-0 flex-col gap-2 border-t border-line p-3">
      <h2 className={`${HEADING} px-0.5`}>{WORDS.panels.assets}</h2>
      {list.length > 0 && (
        <div className="-mx-1.5 min-h-0 overflow-y-auto px-1.5">
          {list.map((asset) => {
            const uses = editor.usesOf(asset.id);
            const error = editor.library.error(asset.id);
            return (
              <div
                key={asset.id}
                draggable={asset.type !== "script"}
                title={error ?? (asset.type === "script" ? "Double-click to open it. Add it to an object in the inspector." : "Drag into the scene, or double-click, to place it")}
                className={`group flex min-h-[30px] items-center gap-2 rounded-lg py-[3px] pr-1 pl-2 text-[13.5px]/[1.2] font-semibold hover:bg-inset ${error ? "text-danger" : ""}`}
                onDragStart={(event) => {
                  event.dataTransfer.setData(ASSET_DRAG, asset.id);
                  event.dataTransfer.effectAllowed = "copy";
                }}
                onDoubleClick={() => (asset.type === "script" ? openScript(asset.id) : editor.placeAsset(asset.id))}
              >
                <span className={error ? "" : "text-dim"}>
                  {asset.type === "script" ? <CodeIcon /> : <ModelIcon />}
                </span>
                <span className="min-w-0 flex-1 truncate">{asset.name}</span>
                <span className="shrink-0 pr-1 font-mono text-[11px] font-medium text-dim group-hover:hidden">{asset.type === "model" ? formatSize(asset.size) : asset.type === "script" ? WORDS.script.toLowerCase() : trianglesOf(editor.library.stats(asset.id)?.triangles)}</span>
                <span className="hidden shrink-0 items-center text-[12px] font-medium text-dim group-hover:flex">
                  {uses > 0 ? (
                    <span className="pr-1">{uses === 1 ? "used once" : `used ${uses} times`}</span>
                  ) : (
                    <button type="button" aria-label={`Remove ${asset.name}`} className="flex size-6 items-center justify-center rounded-md hover:text-danger" onClick={() => editor.removeAsset(asset.id)}>
                      <TrashIcon size={14} />
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <button
        type="button"
        onClick={() => void importFromDisk(editor)}
        className="shrink-0 rounded-[10px] border border-dashed border-edge px-2.5 py-3 text-center text-[12.5px]/[1.4] text-dim transition-colors hover:bg-inset hover:text-ink"
      >
        Drop a <code className="font-mono text-[11.5px]">.glb</code> or <code className="font-mono text-[11.5px]">.gltf</code> model here, or click to choose one
      </button>
    </div>
  );
}

/** "312 tris": how heavy a built model is, in the short form 3D tools use. */
function trianglesOf(count: number | undefined): string {
  return count === undefined ? "" : `${count} tris`;
}
