// The imported files of the project. Drag one into the viewport, or double-click it, to
// place another copy in the scene.

import { useEditor, useEditorState, useLibraryVersion } from "../hooks";
import { IconButton } from "./buttons";
import { ASSET_DRAG, formatSize, importFromDisk } from "./files";
import { ImportIcon, ModelIcon, TrashIcon } from "./icons";
import { PanelHeader } from "./panels";

export function Assets() {
  const editor = useEditor();
  const assets = useEditorState((state) => state.scene.assets);
  // Read so that the use counts follow the scene, and the error marks follow the loading.
  useEditorState((state) => state.scene.nodes);
  useLibraryVersion();
  const list = Object.values(assets);

  return (
    <div className="flex max-h-[42%] shrink-0 flex-col border-t border-line">
      <PanelHeader title="Assets">
        <IconButton label="Import model" onClick={() => void importFromDisk(editor)}>
          <ImportIcon />
        </IconButton>
      </PanelHeader>
      <div className="min-h-0 overflow-y-auto pb-2">
        {list.length === 0 && <p className="px-3 pb-2 text-faint">Drop a .glb file anywhere to import it.</p>}
        {list.map((asset) => {
          const uses = editor.usesOf(asset.id);
          const error = editor.library.error(asset.id);
          return (
            <div
              key={asset.id}
              draggable
              title={error ?? "Drag into the scene, or double-click, to place it"}
              className="group flex h-6 items-center gap-1.5 pr-1 pl-3 hover:bg-hover/60"
              onDragStart={(event) => {
                event.dataTransfer.setData(ASSET_DRAG, asset.id);
                event.dataTransfer.effectAllowed = "copy";
              }}
              onDoubleClick={() => editor.placeAsset(asset.id)}
            >
              <span className={error ? "text-danger" : "text-faint"}>
                <ModelIcon />
              </span>
              <span className={`min-w-0 flex-1 truncate ${error ? "text-danger" : ""}`}>{asset.name}</span>
              <span className="shrink-0 text-faint tabular-nums group-hover:hidden">{formatSize(asset.size)}</span>
              <span className="hidden shrink-0 items-center text-faint group-hover:flex">
                {uses > 0 ? (
                  <span className="pr-1">{uses === 1 ? "used once" : `used ${uses} times`}</span>
                ) : (
                  <button type="button" aria-label={`Remove ${asset.name}`} className="flex size-5 items-center justify-center rounded hover:text-danger" onClick={() => editor.removeAsset(asset.id)}>
                    <TrashIcon size={14} />
                  </button>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
