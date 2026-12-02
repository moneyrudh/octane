// Undo and redo over commands. The history holds the current scene and two stacks of
// applied commands with their inverses. It does not care who sent a command: a manual edit
// and an agent's tool call are undone the same way.

import { applyCommand, describeCommand, type Command } from "./commands";
import type { Scene } from "./doc";

export type Source = "user" | "agent";

export interface HistoryEntry {
  readonly command: Command;
  readonly inverse: Command;
  readonly label: string;
  readonly source: Source;
  readonly mergeKey?: string;
}

export interface ExecuteOptions {
  /** Shown in the undo menu. Defaults to a description of the command. */
  label?: string;
  /** Who made the change. Defaults to "user". */
  source?: Source;
  /**
   * Joins a stream of small edits into one undo step. While consecutive commands carry the
   * same key and set the same fields of the same nodes, they share one entry: dragging an
   * object across the floor is one undo, not one per frame. Use a new key for each gesture.
   */
  mergeKey?: string;
}

/** What listeners are told after the scene changes. */
export interface Change {
  readonly kind: "do" | "undo" | "redo" | "reset";
  readonly scene: Scene;
  readonly previous: Scene;
  /** The command that was just applied to get from `previous` to `scene`. Absent for a reset. */
  readonly command?: Command;
  readonly source?: Source;
}

export class History {
  private current: Scene;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private listeners = new Set<(change: Change) => void>();

  /** @param limit the most undo steps to keep; the oldest are dropped beyond it. */
  constructor(
    scene: Scene,
    private readonly limit = 500,
  ) {
    this.current = scene;
  }

  get scene(): Scene {
    return this.current;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** The entries that can be undone, oldest first. */
  get entries(): readonly HistoryEntry[] {
    return this.undoStack;
  }

  /** The entries that can be redone. The last one is redone first. */
  get undone(): readonly HistoryEntry[] {
    return this.redoStack;
  }

  /**
   * Applies a command and records it. Throws a `CommandError`, leaving everything as it was,
   * if the command cannot be applied. A command that changes nothing is not recorded.
   */
  execute(command: Command, options: ExecuteOptions = {}): Scene {
    const previous = this.current;
    const { scene, inverse } = applyCommand(previous, command);
    if (scene === previous) return scene;

    const source = options.source ?? "user";
    const top = this.undoStack.at(-1);
    if (top && options.mergeKey !== undefined && top.mergeKey === options.mergeKey && top.source === source && sameTarget(top.command, command)) {
      // The first inverse still restores the state from before the gesture, because every
      // command in it set the same fields.
      this.undoStack[this.undoStack.length - 1] = { ...top, command };
    } else {
      this.undoStack.push({ command, inverse, label: options.label ?? describeCommand(command), source, mergeKey: options.mergeKey });
      if (this.undoStack.length > this.limit) this.undoStack.shift();
    }
    this.redoStack = [];
    this.current = scene;
    this.emit({ kind: "do", scene, previous, command, source });
    return scene;
  }

  /** Undoes the latest entry and returns it, or returns undefined if there is nothing to undo. */
  undo(): HistoryEntry | undefined {
    const entry = this.undoStack.pop();
    if (!entry) return undefined;
    const previous = this.current;
    // The redo entry is built from what undoing actually did, so the pair always matches,
    // even for an entry that was merged from many commands.
    const { scene, inverse } = applyCommand(previous, entry.inverse);
    this.redoStack.push({ ...entry, command: inverse, mergeKey: undefined });
    this.current = scene;
    this.emit({ kind: "undo", scene, previous, command: entry.inverse, source: entry.source });
    return entry;
  }

  redo(): HistoryEntry | undefined {
    const entry = this.redoStack.pop();
    if (!entry) return undefined;
    const previous = this.current;
    const { scene, inverse } = applyCommand(previous, entry.command);
    this.undoStack.push({ ...entry, inverse });
    this.current = scene;
    this.emit({ kind: "redo", scene, previous, command: entry.command, source: entry.source });
    return entry;
  }

  /** Ends any merge in progress, so the next command starts a new undo step whatever its key. */
  seal(): void {
    const top = this.undoStack.at(-1);
    if (top?.mergeKey !== undefined) this.undoStack[this.undoStack.length - 1] = { ...top, mergeKey: undefined };
  }

  /** Replaces the scene and forgets all history, as when another project is opened. */
  reset(scene: Scene): void {
    const previous = this.current;
    this.current = scene;
    this.undoStack = [];
    this.redoStack = [];
    this.emit({ kind: "reset", scene, previous });
  }

  subscribe(listener: (change: Change) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(change: Change): void {
    for (const listener of this.listeners) listener(change);
  }
}

/**
 * True if two commands set exactly the same fields of the same things, so that the second
 * overwrites everything the first wrote. Only then can they share one undo entry.
 */
function sameTarget(a: Command, b: Command): boolean {
  if (a.type === "update_node" && b.type === "update_node") {
    return a.id === b.id && sameKeys(a.patch, b.patch) && sameKeys(a.patch.transform, b.patch.transform);
  }
  if (a.type === "update_scene" && b.type === "update_scene") {
    return sameKeys(a.patch, b.patch) && sameKeys(a.patch.environment, b.patch.environment);
  }
  if (a.type === "batch" && b.type === "batch") {
    return a.commands.length === b.commands.length && a.commands.every((step, i) => sameTarget(step, b.commands[i]!));
  }
  return false;
}

function sameKeys(a: object | null | undefined, b: object | null | undefined): boolean {
  const left = Object.keys(a ?? {}).sort();
  const right = Object.keys(b ?? {}).sort();
  return left.length === right.length && left.every((key, i) => key === right[i]);
}
