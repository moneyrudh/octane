// Getting model files from the user's disk into the project.

import type { Editor } from "../store";

/** Marks a drag that carries an asset from the assets panel. The data is the asset's ID. */
export const ASSET_DRAG = "application/x-octane-asset";

/** Opens the system's file chooser. Resolves with nothing if the user cancels. */
export function pickModelFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".glb,.gltf";
    input.multiple = true;
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
}

export async function importFromDisk(editor: Editor): Promise<void> {
  await editor.importFiles(await pickModelFiles());
}

/** True if a drag is carrying files from outside the browser. */
export function carriesFiles(transfer: DataTransfer | null): boolean {
  return transfer?.types.includes("Files") ?? false;
}

/** "840 B", "12 KB", "3.4 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1e6) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1e6).toFixed(1)} MB`;
}
