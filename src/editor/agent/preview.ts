// Shows the objects of an `add_objects` call while the model is still writing it.
//
// A tool call arrives as JSON text, a few characters at a time. Each object in its list is
// complete long before the call is, so it can be built and shown at once: the user watches a
// scene being made instead of waiting for it to appear. What is shown is a preview only
// (`Editor.setDraft`); nothing goes into the document until the whole call has arrived and
// been checked, and if it fails or is stopped the previews are gone.

import { applyCommand } from "../../engine/scene/commands";
import type { Scene, Vec3 } from "../../engine/scene/doc";
import type { Editor } from "../store";
import { addCommand, AddObject, previewKey, type InsertCommand } from "./tools";

/** The finished items of the list under `key` in a JSON object whose text is still being written. */
export function finishedItems(json: string, key: string): unknown[] {
  const list = startOfList(json, key);
  if (list === -1) return [];
  const items: unknown[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let at = list; at < json.length; at++) {
    const char = json[at]!;
    if (inString) {
      if (char === "\\") at++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{" || char === "[") {
      if (depth === 0) start = at;
      depth++;
    } else if (char === "}" || char === "]") {
      // The bracket that closes the list itself.
      if (depth === 0) break;
      depth--;
      if (depth > 0) continue;
      try {
        items.push(JSON.parse(json.slice(start, at + 1)));
      } catch {
        break;
      }
    }
  }
  return items;
}

/** Where the items of the list under `key` begin, just after its opening bracket. -1 if it has not been written yet. */
function startOfList(json: string, key: string): number {
  const found = new RegExp(`^\\s*\\{\\s*"${key}"\\s*:\\s*\\[`).exec(json);
  return found ? found[0].length : -1;
}

/** Follows one `add_objects` call as it is written. Give it each piece of the call's JSON as it arrives. */
export class AddPreview {
  private json = "";
  private keys: string[] = [];
  private kinds: { group: boolean; top: boolean }[] = [];
  private commands: InsertCommand[] = [];
  private readonly spot: Vec3;
  /** Set once an object turns out wrong. The call will fail when it lands, so nothing more is shown. */
  private stopped = false;

  constructor(
    private readonly editor: Editor,
    private readonly call: string,
  ) {
    this.spot = editor.spot();
  }

  feed(piece: string): void {
    if (this.stopped) return;
    this.json += piece;
    const items = finishedItems(this.json, "objects");
    if (items.length <= this.commands.length) return;

    try {
      // Built on the document as it is now: the user may have edited it since the last object arrived.
      let scene: Scene = this.editor.getState().scene;
      for (const command of this.commands) scene = applyCommand(scene, command).scene;
      const inCall = new Set(this.commands.map((command) => command.nodes[0]!.id));
      for (const item of items.slice(this.commands.length)) {
        const spec = AddObject.parse(item);
        const command = addCommand(this.editor, scene, spec, this.spot);
        scene = applyCommand(scene, command).scene;
        this.keys.push(previewKey(spec));
        this.kinds.push({ group: spec.kind === "group", top: spec.parent === undefined || !inCall.has(spec.parent) });
        this.commands.push(command);
        inCall.add(command.nodes[0]!.id);
      }
    } catch {
      this.stopped = true;
      return;
    }
    this.editor.setDraft(this.call, [...this.keys], [...this.commands], this.shown());
  }

  /**
   * How many of the objects to show. A group arrives whole: the last group at the top of the
   * call is held back, with what is inside it so far, until the next thing begins or the call
   * lands, because more parts may still be on their way.
   */
  private shown(): number {
    const lastTop = this.kinds.findLastIndex((kind) => kind.top);
    return lastTop !== -1 && this.kinds[lastTop]!.group ? lastTop : this.commands.length;
  }
}
