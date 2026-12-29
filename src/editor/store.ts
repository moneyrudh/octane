// The editor's state, and everything a person can do in the editor.
//
// Every button, shortcut, drag and typed value ends up as a method call here, and every
// method that changes the scene does it by running a command through the history. The agent
// will run the same commands through the same history, so undo, redo and the saved project
// treat both alike.
//
// Nothing in this file touches React or the DOM, so all of it can be tested headless. The
// viewport is reached through the small `ViewLink` interface, and may be absent.

import { modelFormat, type AssetLibrary } from "../engine/render/assets";
import type { EffectStyle } from "../engine/render/effects";
import type { TransformEdit } from "../engine/render/gizmo";
import { primitiveBase } from "../engine/render/primitives";
import type { Shot, ViewName } from "../engine/render/shots";
import { applyCommand, CommandError, touchedNodes, type Command, type NodePatch, type ScenePatch } from "../engine/scene/commands";
import {
  allNodes,
  childrenOf,
  copySubtree,
  DEFAULT_CAMERA,
  findAsset,
  findNode,
  isSelfOrAncestor,
  makeNode,
  newId,
  starterScene,
  topLevelOnly,
  uniqueName,
  usersOf,
  type Light,
  type PrimitiveShape,
  type Scene,
  type SceneNode,
  type Vec3,
} from "../engine/scene/doc";
import { History, type Change, type HistoryEntry, type Source } from "../engine/scene/history";
import { reparentTransform, round } from "../engine/scene/math";
import { LIGHT_COLORS, newMaterial } from "./palette";
import { WORDS } from "./words";

export type Tool = "select" | "move" | "rotate" | "scale";
export type Space = "world" | "local";

/** A short message shown over the viewport for a few seconds. */
export interface Notice {
  readonly id: number;
  readonly text: string;
  readonly kind: "info" | "error";
}

export interface EditorState {
  readonly scene: Scene;
  /** IDs of the selected nodes, in the order they were selected. The last is the most recent. */
  readonly selection: readonly string[];
  readonly tool: Tool;
  readonly space: Space;
  readonly snap: boolean;
  /** What undo and redo would do next, for tooltips. Undefined when there is nothing to do. */
  readonly undoLabel: string | undefined;
  readonly redoLabel: string | undefined;
  readonly notice: Notice | undefined;
  /** What the last change to the scene touched, for showing it. Undefined until something changes. */
  readonly touch: Touch | undefined;
  /** True while the agent's turn is running. */
  readonly busy: boolean;
  /**
   * The nodes the agent has added or changed in the turn that is running. They, and everything
   * inside them, are the agent's until the turn ends: the user can look but not edit. See `isLocked`.
   */
  readonly locks: ReadonlySet<string>;
  /** What the agent is writing into a call that has not landed yet. */
  readonly preview: Preview | undefined;
  /** The agent's last turn, while its changes can still be taken back as one. */
  readonly lastTurn: FinishedTurn | undefined;
}

/**
 * Objects the agent is writing into a call that has not landed yet. They are drawn and listed
 * so the user sees them arrive, but they are not in the document: if the call fails or is
 * stopped they are gone, and nothing was ever added.
 */
export interface Preview {
  /** The document with the previewed nodes added. This is what the 3D view draws. */
  readonly scene: Scene;
  /** Every previewed node. */
  readonly ids: readonly string[];
  /** The previewed nodes that are not inside another previewed node. */
  readonly tops: readonly string[];
}

/** A turn of the agent that changed the scene and is over. */
export interface FinishedTurn {
  /** How many undo steps it left. */
  readonly steps: number;
  /** False if it was stopped or failed part-way. */
  readonly finished: boolean;
}

type InsertNodes = Extract<Command, { type: "insert_nodes" }>;

/** One call's worth of previewed objects. See `Editor.setDraft`. */
interface Draft {
  readonly call: string;
  /** What the call's objects were built from, one text per object, to recognise the call when it lands. */
  readonly keys: readonly string[];
  /** One command per object, in the call's order. */
  readonly commands: readonly InsertNodes[];
  /** How many of the commands are shown. The last group waits until what is inside it has arrived. */
  readonly shown: number;
}

/** The last change to the scene: what to draw attention to, and how strongly. */
export interface Touch {
  /** Goes up with every change, to tell one from the next. */
  readonly stamp: number;
  /** When it happened, in the page's clock (`performance.now()`). */
  readonly time: number;
  readonly style: EffectStyle;
  /** The nodes it added or changed that are still in the scene. Empty when `style` asks for no attention. */
  readonly ids: readonly string[];
  /** The nodes it removed, as they were: only the top of each removed group. */
  readonly removed: readonly SceneNode[];
  /** The scene before the change. */
  readonly before: Scene;
  /** Nodes it added that were already on screen as previews, so they need no entrance. */
  readonly landed: readonly string[];
}

/** What the editor needs from the 3D view. */
export interface ViewLink {
  focus(ids?: readonly string[]): void;
  reveal(ids: readonly string[]): void;
  /** The point on the ground under a place on the screen, or under the middle of the view. */
  groundPoint(clientX?: number, clientY?: number): Vec3;
  /** Pictures of the scene for the agent. See `Viewport.capture`. */
  capture(views: readonly ViewName[], ids?: readonly string[]): Shot[];
  /** Shows a game in place of the scene, or the scene again with `null`. See `Viewport.showGame`. */
  showGame(game: { scene: Scene; camera: string | undefined; fov: number } | null): void;
  /** Moves the objects of the game being shown. See `Viewport.pose`. */
  pose(ids: readonly string[], transforms: Float32Array): void;
}

export class Editor {
  readonly history: History;
  private state: EditorState;
  private listeners = new Set<() => void>();
  private view: ViewLink | undefined;
  /** While set, commands that keep setting the same fields share one undo step. */
  private gesture: string | undefined;
  private gestures = 0;
  private notices = 0;
  /** What to select once the command now running has been applied. */
  private selectNext: readonly string[] | undefined;
  /** How to show the command now running, when the caller knows better than the usual rules. */
  private effectNext: EffectStyle | undefined;
  private touches = 0;
  private drafts: Draft[] = [];
  /** The previewed nodes that the command now running puts into the document. */
  private landing: readonly string[] = [];
  /** True from `claimDraft` until the command that lands the draft has run. */
  private claimed = false;
  /** The undo steps the agent's turn has left so far. */
  private turnSteps: HistoryEntry[] = [];
  /** What the user did during the agent's turn that the agent has not been told yet. */
  private userEdits: string[] = [];
  /** Nodes the user changed during the turn, with what they did. The agent may not act on these until it has been told. */
  private stale = new Map<string, string>();

  constructor(
    scene: Scene,
    readonly library: AssetLibrary,
  ) {
    this.history = new History(scene);
    this.state = { scene, selection: [], tool: "move", space: "world", snap: false, undoLabel: undefined, redoLabel: undefined, notice: undefined, touch: undefined, busy: false, locks: NO_LOCKS, preview: undefined, lastTurn: undefined };
    this.history.subscribe((change) => this.sceneChanged(change));
  }

  // Arrow functions, so they can be handed to React's useSyncExternalStore as they are.
  getState = (): EditorState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Connects the 3D view, or disconnects it with `undefined`. */
  attachView(view: ViewLink | undefined): void {
    this.view = view;
  }

  // -------------------------------------------------------------------------
  // Commands and history
  // -------------------------------------------------------------------------

  /**
   * Runs a command. Returns false, and shows why, if it cannot be applied.
   * `select` is what to select afterwards.
   */
  execute(command: Command, options: { label?: string; select?: readonly string[]; effect?: EffectStyle } = {}): boolean {
    const held = this.state.busy ? affected(this.state.scene, command).find((id) => this.isLocked(id) || this.holdsLocked(id, command)) : undefined;
    if (held !== undefined) {
      this.notify(`${findNode(this.state.scene, held)?.name ?? "That"} is locked while the agent works on it.`, "info");
      return false;
    }
    try {
      this.run(command, { ...options, source: "user" });
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      this.notify(error.message, "error");
      return false;
    }
    return true;
  }

  /**
   * Runs a command the agent sent, through the same history as the user's own edits. A
   * command that cannot be applied throws its `CommandError` instead of showing a message, so
   * that the tool can tell the model why.
   */
  executeForAgent(command: Command, options: { label?: string; select?: readonly string[] } = {}): void {
    const before = this.history.entries.length;
    try {
      // The agent may not act on an object the user changed since the agent last saw it.
      const changed = affected(this.state.scene, command).filter((id) => this.stale.has(id));
      if (changed.length > 0) {
        const what = changed.map((id) => `${findNode(this.state.scene, id)?.name ?? id} (${id}): ${this.stale.get(id)!}`).join("; ");
        for (const id of changed) this.stale.delete(id);
        throw new CommandError(`Not done: the user changed this while you were working. ${what}. Their change stands. Read the scene again if you need its state now, and call again only if this is still wanted.`);
      }
      this.run(command, { ...options, source: "agent" });
    } finally {
      this.settleClaim();
    }
    if (!this.state.busy) return;
    const entry = this.history.entries.at(-1);
    if (this.history.entries.length > before && entry) this.turnSteps.push(entry);
    // A model or script that was rewritten changes every object that uses it.
    this.hold([...touchedNodes(command), ...changedAssets(command).flatMap((id) => usersOf(this.state.scene, id))]);
  }

  /**
   * The agent takes hold of these nodes for the rest of its turn: the user can look at them
   * but not edit them. Called for what the agent changes, and for what it reads closely
   * before changing it, so the lock is there from the moment the agent turns to an object.
   * Does nothing outside a turn.
   */
  hold(ids: readonly string[]): void {
    if (!this.state.busy) return;
    const scene = this.state.scene;
    // Holding a node holds what is inside it, so only the outermost are kept.
    const all = new Set([...this.state.locks, ...ids.filter((id) => findNode(scene, id))]);
    const outermost = [...all].filter((id) => {
      for (let at = findNode(scene, id)?.parent ?? null; at !== null; at = findNode(scene, at)?.parent ?? null) if (all.has(at)) return false;
      return true;
    });
    if (outermost.length !== this.state.locks.size || outermost.some((id) => !this.state.locks.has(id))) this.set({ locks: new Set(outermost) });
  }

  /** The same for a model or a script: holds every object that uses it. */
  holdAsset(id: string): void {
    this.hold(usersOf(this.state.scene, id));
  }

  private run(command: Command, options: { label?: string; select?: readonly string[]; effect?: EffectStyle; source: Source }): void {
    this.selectNext = options.select;
    this.effectNext = options.effect;
    try {
      // A drag the user has in hand is theirs alone: the agent's edits never join its undo step.
      this.history.execute(command, { label: options.label, source: options.source, mergeKey: options.source === "user" ? this.gesture : undefined });
    } catch (error) {
      this.selectNext = undefined;
      throw error;
    } finally {
      this.effectNext = undefined;
    }
    // Still set if the command changed nothing, in which case nobody was told.
    if (this.selectNext) this.select(this.selectNext);
    this.selectNext = undefined;
  }

  undo(): void {
    if (this.waitsForAgent()) return;
    this.endGesture();
    this.history.undo();
  }

  redo(): void {
    if (this.waitsForAgent()) return;
    this.endGesture();
    this.history.redo();
  }

  /** Undo and redo share one history with the agent, so they wait while it is in the middle of a turn. */
  private waitsForAgent(): boolean {
    if (!this.state.busy) return false;
    this.notify("Undo waits until the agent has finished. Stop it first to undo now.", "info");
    return true;
  }

  // -------------------------------------------------------------------------
  // The agent's turn
  // -------------------------------------------------------------------------

  /** The agent starts a turn. Until `endTurn`, what it touches is locked to the user and undo waits. */
  beginTurn(): void {
    this.endGesture();
    this.turnSteps = [];
    this.userEdits = [];
    this.stale.clear();
    this.set({ busy: true, locks: NO_LOCKS, lastTurn: undefined });
  }

  /**
   * The agent's turn is over, however it ended. Everything is unlocked, and previews of a call
   * that never landed are gone. `finished` is false if the turn was stopped or failed.
   */
  endTurn(finished = true): void {
    this.drafts = [];
    this.userEdits = [];
    this.stale.clear();
    this.set({ busy: false, locks: NO_LOCKS, preview: undefined, lastTurn: this.turnSteps.length > 0 ? { steps: this.turnSteps.length, finished } : undefined });
  }

  /** Whether the agent holds this node in the turn that is running: it, or a node it is inside. */
  isLocked(id: string): boolean {
    const { locks, scene } = this.state;
    if (locks.size === 0) return false;
    for (let at: string | null = id; at !== null; at = findNode(scene, at)?.parent ?? null) if (locks.has(at)) return true;
    return false;
  }

  /** Whether removing this node would take something the agent holds with it. */
  private holdsLocked(id: string, command: Command): boolean {
    if (!removes(command, id)) return false;
    const { scene, locks } = this.state;
    return [...locks].some((locked) => isSelfOrAncestor(scene, id, locked));
  }

  /**
   * Shows the objects of a call the agent is still writing. `commands` adds them one by one,
   * in the call's order, and the first `shown` of them are drawn. `keys` holds what each was
   * built from, so that the call is recognised when it lands (`claimDraft`). Calling this
   * again for the same call replaces what was shown for it.
   */
  setDraft(call: string, keys: readonly string[], commands: readonly InsertNodes[], shown: number): void {
    const draft: Draft = { call, keys, commands, shown };
    const at = this.drafts.findIndex((other) => other.call === call);
    // A draft with nothing in it is a draft taken away.
    if (commands.length === 0) this.drafts = this.drafts.filter((other) => other.call !== call);
    else if (at === -1) this.drafts.push(draft);
    else this.drafts[at] = draft;
    this.set({ preview: this.previewOver(this.state.scene) });
  }

  /**
   * The call these objects were previewed for has arrived in full: hands back the commands
   * that were built for the preview, so the very same objects go into the document, and
   * forgets the preview. Undefined if no preview matches, in which case they are built afresh.
   */
  claimDraft(keys: readonly string[]): readonly InsertNodes[] | undefined {
    const at = this.drafts.findIndex((draft) => draft.keys.length <= keys.length && draft.keys.every((key, index) => key === keys[index]));
    if (at === -1) return undefined;
    const [draft] = this.drafts.splice(at, 1);
    const shown = draft!.commands.slice(0, draft!.shown).flatMap((command) => command.nodes.map((node) => node.id));
    // Told to the view with the change that lands them. If nothing lands, `executeForAgent` clears the preview.
    this.landing = shown;
    this.claimed = true;
    return draft!.commands;
  }

  /** Ends a claim made with `claimDraft`: whether the call landed or failed, its previews are over. */
  settleClaim(): void {
    if (!this.claimed) return;
    this.claimed = false;
    this.landing = [];
    this.set({ preview: this.previewOver(this.state.scene) });
  }

  /** What the user did by hand during this turn that the agent has not been told, oldest first. Telling it is the caller's job. */
  takeUserEdits(): string[] {
    const edits = this.userEdits;
    this.userEdits = [];
    this.stale.clear();
    return edits;
  }

  /**
   * Takes back everything the agent's last turn did, as one new undo step. What the user did
   * meanwhile stays, since the agent's objects were locked to them. Returns false, and says
   * why, if it cannot be done.
   */
  undoTurn(): boolean {
    if (this.state.busy || !this.state.lastTurn) return false;
    const steps = this.turnSteps.filter((step) => this.history.entries.includes(step));
    if (steps.length === 0) {
      this.set({ lastTurn: undefined });
      return false;
    }
    const done = this.execute({ type: "batch", commands: steps.map((step) => step.inverse).reverse() }, { label: "Undo the agent's turn", effect: "clear" });
    if (done) {
      this.turnSteps = [];
      this.set({ lastTurn: undefined });
    }
    return done;
  }

  /** The preview for the drafts there are, on top of `scene`. A draft that no longer fits the scene is not shown. */
  private previewOver(scene: Scene): Preview | undefined {
    let shown = scene;
    const ids: string[] = [];
    for (const draft of this.drafts) {
      let next = shown;
      const added: string[] = [];
      try {
        for (const command of draft.commands.slice(0, draft.shown)) {
          next = applyCommand(next, command).scene;
          added.push(...command.nodes.map((node) => node.id));
        }
      } catch (error) {
        if (!(error instanceof CommandError)) throw error;
        continue;
      }
      shown = next;
      ids.push(...added);
    }
    if (ids.length === 0) return undefined;
    const previewed = new Set(ids);
    return { scene: shown, ids, tops: ids.filter((id) => !previewed.has(findNode(shown, id)?.parent ?? "")) };
  }

  /**
   * Starts a continuous edit, such as dragging a handle or scrubbing a number. Until
   * `endGesture`, commands that set the same fields of the same nodes are one undo step.
   */
  beginGesture(): void {
    this.gesture = `gesture-${++this.gestures}`;
  }

  endGesture(): void {
    this.gesture = undefined;
    this.history.seal();
  }

  // -------------------------------------------------------------------------
  // Selection and tools
  // -------------------------------------------------------------------------

  select(ids: readonly string[]): void {
    const { scene, selection } = this.state;
    const next = [...new Set(ids)].filter((id) => findNode(scene, id));
    if (sameList(next, selection)) return;
    this.set({ selection: next });
  }

  /** A click on a node, or on nothing (`null`). `extend` adds to or takes from the selection instead of replacing it. */
  pick(id: string | null, extend = false): void {
    const { selection } = this.state;
    if (id === null) {
      if (!extend) this.select([]);
    } else if (!extend) {
      this.select([id]);
    } else if (selection.includes(id)) {
      this.select(selection.filter((other) => other !== id));
    } else {
      this.select([...selection, id]);
    }
  }

  selectAll(): void {
    this.select(allNodes(this.state.scene).map((node) => node.id));
  }

  setTool(tool: Tool): void {
    this.set({ tool });
  }

  setSpace(space: Space): void {
    this.set({ space });
  }

  setSnap(snap: boolean): void {
    this.set({ snap });
  }

  /** Flies the camera to the selection, or to the whole scene if nothing is selected. */
  focusSelection(): void {
    this.view?.focus(this.state.selection);
  }

  /** Where new things go: the ground under the middle of the view, on a half-unit grid. */
  spot(): Vec3 {
    const [x, , z] = this.view?.groundPoint() ?? [0, 0, 0];
    return [Math.round(x * 2) / 2, 0, Math.round(z * 2) / 2];
  }

  /** Brings these nodes into view if they are out of it. */
  reveal(ids: readonly string[]): void {
    this.view?.reveal(ids);
  }

  /** Pictures of the scene for the agent. None when there is no 3D view to take them with. */
  capture(views: readonly ViewName[], ids: readonly string[] = []): Shot[] {
    return this.view?.capture(views, ids) ?? [];
  }

  /** Shows a game in place of the scene, or the scene again with `null`. Nothing happens without a 3D view. */
  showGame(game: { scene: Scene; camera: string | undefined; fov: number } | null): void {
    this.view?.showGame(game);
  }

  pose(ids: readonly string[], transforms: Float32Array): void {
    this.view?.pose(ids, transforms);
  }

  // -------------------------------------------------------------------------
  // Adding and removing
  // -------------------------------------------------------------------------

  addPrimitive(shape: PrimitiveShape): void {
    const [x, , z] = this.spot();
    this.insert({
      name: WORDS.shapes[shape],
      transform: { position: [x, primitiveBase(shape), z], rotation: [0, 0, 0], scale: [1, 1, 1] },
      mesh: { type: "primitive", shape },
      material: newMaterial(shape),
    });
  }

  addLight(type: Light["type"]): void {
    const [x, , z] = this.spot();
    if (type === "directional") {
      this.insert({
        name: WORDS.lights.directional,
        transform: { position: [x, 5, z], rotation: [-50, 30, 0], scale: [1, 1, 1] },
        light: { type, color: LIGHT_COLORS.directional, intensity: 2, castShadow: true },
      });
    } else {
      this.insert({
        name: WORDS.lights.point,
        transform: { position: [x, 2, z], rotation: [0, 0, 0], scale: [1, 1, 1] },
        light: { type, color: LIGHT_COLORS.point, intensity: 12, castShadow: false },
      });
    }
  }

  /** A node with nothing to draw: a group for other nodes, or a marker for a position. */
  addEmpty(): void {
    const [x, , z] = this.spot();
    this.insert({ name: WORDS.group, transform: { position: [x, 0, z], rotation: [0, 0, 0], scale: [1, 1, 1] } });
  }

  /** A camera a little behind and above the middle of the view, looking at it. */
  addCamera(): void {
    const [x, , z] = this.spot();
    this.insert({ name: WORDS.camera, transform: { position: [x, 4, z + 9], rotation: [-20, 0, 0], scale: [1, 1, 1] }, camera: DEFAULT_CAMERA });
  }

  /** Makes a new script with a little code to start from. With `nodeId`, the node runs it. Returns the script's asset ID. */
  addScript(nodeId?: string): string | undefined {
    const scene = this.state.scene;
    const node = nodeId === undefined ? undefined : findNode(scene, nodeId);
    const count = Object.values(scene.assets).filter((asset) => asset.type === "script").length;
    const asset = { id: newId((candidate) => findAsset(scene, candidate) !== undefined), name: node ? `${node.name} script` : `${WORDS.script} ${count + 1}`, type: "script", code: NEW_SCRIPT } as const;
    const commands: Command[] = [{ type: "add_asset", asset }];
    if (node) commands.push({ type: "update_node", id: node.id, patch: { scripts: [...(node.scripts ?? []), { asset: asset.id, props: {} }] } });
    return this.execute({ type: "batch", commands }, { label: `Add ${asset.name}` }) ? asset.id : undefined;
  }

  /** Makes a node run a script it does not run yet. */
  attachScript(nodeId: string, assetId: string): void {
    const node = findNode(this.state.scene, nodeId);
    if (!node || node.scripts?.some((use) => use.asset === assetId)) return;
    this.updateNode(nodeId, { scripts: [...(node.scripts ?? []), { asset: assetId, props: {} }] }, `Add script to ${node.name}`);
  }

  detachScript(nodeId: string, assetId: string): void {
    const node = findNode(this.state.scene, nodeId);
    if (!node) return;
    this.updateNode(nodeId, { scripts: (node.scripts ?? []).filter((use) => use.asset !== assetId) }, `Remove script from ${node.name}`);
  }

  /** Changes the name or the code of a script, or of a model made by a program. */
  updateAsset(assetId: string, patch: { name?: string; code?: string }): boolean {
    const asset = findAsset(this.state.scene, assetId);
    return asset !== undefined && this.execute({ type: "update_asset", id: assetId, patch }, { label: `Edit ${patch.name ?? asset.name}` });
  }

  deleteSelection(): void {
    const { scene, selection } = this.state;
    const ids = topLevelOnly(scene, selection);
    if (ids.length === 0) return;
    this.execute({ type: "batch", commands: ids.map((id) => ({ type: "remove_node", id })) }, { label: `Delete ${this.describe(ids)}` });
  }

  /** Copies each selected node, with everything beneath it, right after the original, and selects the copies. */
  duplicateSelection(): void {
    const ids = this.inTreeOrder(topLevelOnly(this.state.scene, this.state.selection));
    if (ids.length === 0) return;
    // Each copy is made against a scene that already holds the earlier copies, so that
    // names and IDs stay unique across the whole batch.
    let scene = this.state.scene;
    const commands: Command[] = [];
    const copies: string[] = [];
    for (const id of ids) {
      const original = findNode(scene, id)!;
      const nodes = copySubtree(scene, id);
      const command: Command = { type: "insert_nodes", nodes, parent: original.parent, index: childrenOf(scene, original.parent).indexOf(id) + 1 };
      scene = applyCommand(scene, command).scene;
      commands.push(command);
      copies.push(nodes[0]!.id);
    }
    this.execute({ type: "batch", commands }, { label: `Duplicate ${this.describe(ids)}`, select: copies });
  }

  // -------------------------------------------------------------------------
  // Editing nodes
  // -------------------------------------------------------------------------

  updateNode(id: string, patch: NodePatch, label?: string): void {
    this.execute({ type: "update_node", id, patch }, { label: label ?? `Edit ${this.describe([id])}` });
  }

  rename(id: string, name: string): void {
    const trimmed = name.trim().slice(0, 100);
    if (trimmed === "") return;
    this.updateNode(id, { name: trimmed }, "Rename");
  }

  setVisible(ids: readonly string[], visible: boolean): void {
    const commands = ids.map((id): Command => ({ type: "update_node", id, patch: { visible } }));
    this.execute({ type: "batch", commands }, { label: `${visible ? "Show" : "Hide"} ${this.describe(ids)}` });
  }

  /** New transforms from the viewport's handles. Called on every frame of a drag, inside a gesture. */
  transform(edits: readonly TransformEdit[]): void {
    if (edits.length === 0) return;
    const commands = edits.map((edit): Command => ({ type: "update_node", id: edit.id, patch: { transform: edit.transform } }));
    const label = `${WORDS.verbs[this.state.tool]} ${this.describe(edits.map((edit) => edit.id))}`;
    this.execute(commands.length === 1 ? commands[0]! : { type: "batch", commands }, { label });
  }

  /**
   * Moves nodes in the tree: under `parent` (`null` for the top level), just before the
   * sibling `before` (`null` for the end). The nodes stay where they are in the scene; their
   * transforms are rewritten for the new parent.
   */
  moveNodes(ids: readonly string[], parent: string | null, before: string | null): void {
    const start = this.state.scene;
    const moving = this.inTreeOrder(topLevelOnly(start, ids));
    if (moving.length === 0) return;
    // A node cannot go inside itself, and "just before itself" means nothing.
    if (parent !== null && moving.some((id) => isSelfOrAncestor(start, id, parent))) return;
    if (before !== null && (moving.includes(before) || findNode(start, before)?.parent !== parent)) return;

    let scene = start;
    const commands: Command[] = [];
    try {
      for (const id of moving) {
        const siblings = childrenOf(scene, parent).filter((sibling) => sibling !== id);
        const steps: Command[] = [{ type: "move_node", id, parent, index: before === null ? siblings.length : siblings.indexOf(before) }];
        if (findNode(scene, id)!.parent !== parent) steps.push({ type: "update_node", id, patch: { transform: reparentTransform(scene, id, parent) } });
        for (const step of steps) scene = applyCommand(scene, step).scene;
        commands.push(...steps);
      }
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      this.notify(error.message, "error");
      return;
    }
    this.execute({ type: "batch", commands }, { label: `Move ${this.describe(moving)} in tree`, select: moving });
  }

  // -------------------------------------------------------------------------
  // The scene as a whole
  // -------------------------------------------------------------------------

  updateScene(patch: ScenePatch, label = "Edit scene"): void {
    this.execute({ type: "update_scene", patch }, { label });
  }

  renameScene(name: string): void {
    const trimmed = name.trim().slice(0, 100);
    if (trimmed !== "") this.updateScene({ name: trimmed }, "Rename scene");
  }

  /** Replaces everything with the starter scene. It is one command, so undo brings the old scene back. */
  newScene(): void {
    const { scene } = this.state;
    const fresh = starterScene();
    const commands: Command[] = [
      ...scene.roots.map((id): Command => ({ type: "remove_node", id })),
      ...Object.keys(scene.assets).map((id): Command => ({ type: "remove_asset", id })),
      ...fresh.roots.map((id): Command => ({ type: "insert_nodes", nodes: [findNode(fresh, id)!], parent: null })),
      { type: "update_scene", patch: { name: fresh.name, environment: fresh.environment } },
    ];
    // A new scene is a fresh start, not a change to watch.
    this.execute({ type: "batch", commands }, { label: "New scene", select: [], effect: "none" });
  }

  // -------------------------------------------------------------------------
  // Imported models
  // -------------------------------------------------------------------------

  /** Imports model files and places each in the scene, at a point on the ground if one is given. */
  async importFiles(files: readonly File[], at?: Vec3): Promise<void> {
    for (const file of files) await this.importFile(file, at);
  }

  /** Adds another node that draws an asset already in the project. */
  placeAsset(assetId: string, at?: Vec3): void {
    const asset = findAsset(this.state.scene, assetId);
    // A script has nothing to place: it is added to an object instead.
    if (!asset || asset.type === "script") return;
    const node = this.modelNode(assetId, asset.name, at);
    if (this.execute({ type: "insert_nodes", nodes: [node], parent: null }, { label: `Add ${node.name}`, select: [node.id] })) this.view?.reveal([node.id]);
  }

  /** Removes an asset from the project. Refused, with a message, while a node still uses it. */
  removeAsset(assetId: string): void {
    const asset = findAsset(this.state.scene, assetId);
    if (asset) this.execute({ type: "remove_asset", id: assetId }, { label: `Remove ${asset.name}` });
  }

  /** How many nodes draw or run an asset. */
  usesOf(assetId: string): number {
    return usersOf(this.state.scene, assetId).length;
  }

  // -------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------

  notify(text: string, kind: Notice["kind"] = "info"): void {
    this.set({ notice: { id: ++this.notices, text, kind } });
  }

  dismissNotice(): void {
    this.set({ notice: undefined });
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async importFile(file: File, at?: Vec3): Promise<void> {
    const format = modelFormat(file.name);
    if (!format) {
      this.notify(`Can't import "${file.name}". Models must be .glb or .gltf files.`, "error");
      return;
    }
    const id = newId((candidate) => findAsset(this.state.scene, candidate) !== undefined || this.library.template(candidate) !== undefined);
    const asset = { id, name: file.name.slice(0, 200), type: "model", format, size: file.size } as const;
    try {
      await this.library.add(asset, await file.arrayBuffer());
    } catch (error) {
      this.notify(`Can't import "${file.name}": ${error instanceof Error ? error.message : String(error)}`, "error");
      return;
    }
    const node = this.modelNode(id, file.name, at);
    const commands: Command[] = [
      { type: "add_asset", asset },
      { type: "insert_nodes", nodes: [node], parent: null },
    ];
    if (this.execute({ type: "batch", commands }, { label: `Import ${file.name}`, select: [node.id] })) this.view?.reveal([node.id]);
  }

  private modelNode(assetId: string, fileName: string, at?: Vec3): SceneNode {
    const [x, , z] = at ?? this.spot();
    // Many models have their origin at their centre. Lift those so they stand on the ground.
    const lowest = this.library.bounds(assetId)?.min.y ?? 0;
    const scene = this.state.scene;
    return makeNode({
      id: newId((candidate) => findNode(scene, candidate) !== undefined),
      name: uniqueName(scene, fileName.replace(/\.[^.]+$/, "").slice(0, 90) || "Model"),
      transform: { position: [x, lowest < 0 ? round(-lowest, 4) : 0, z], rotation: [0, 0, 0], scale: [1, 1, 1] },
      mesh: { type: "model", asset: assetId },
    });
  }

  private insert(fields: Omit<Partial<SceneNode>, "id" | "name"> & { name: string }): void {
    const scene = this.state.scene;
    const node = makeNode({ ...fields, id: newId((candidate) => findNode(scene, candidate) !== undefined), name: uniqueName(scene, fields.name) });
    this.execute({ type: "insert_nodes", nodes: [node], parent: null }, { label: `Add ${node.name}`, select: [node.id] });
  }

  /** "Box", or "3 objects". */
  private describe(ids: readonly string[]): string {
    if (ids.length !== 1) return `${ids.length} objects`;
    return findNode(this.state.scene, ids[0]!)?.name ?? "object";
  }

  private inTreeOrder(ids: readonly string[]): string[] {
    const wanted = new Set(ids);
    return allNodes(this.state.scene).flatMap((node) => (wanted.has(node.id) ? [node.id] : []));
  }

  private sceneChanged(change: Change): void {
    const { scene } = change;
    let selection = this.selectNext ?? this.state.selection;
    this.selectNext = undefined;
    // After an undo or redo, select what it changed, so the user sees what just happened.
    if ((change.kind === "undo" || change.kind === "redo") && change.command) {
      const touched = new Set(touchedNodes(change.command));
      const present = allNodes(scene).flatMap((node) => (touched.has(node.id) ? [node.id] : []));
      if (present.length > 0) selection = present;
    }
    // A model made by a program is built from the document, so an undo or redo that changes the program must rebuild it.
    if (scene.assets !== this.state.scene.assets) this.library.load(Object.values(scene.assets));
    const alive = selection.filter((id) => findNode(scene, id));
    // What the user does while the agent works is kept, to tell the agent.
    if (this.state.busy && change.kind === "do" && change.source === "user" && change.command) {
      const label = this.history.entries.at(-1)?.label ?? "Changed the scene";
      if (this.userEdits.at(-1) !== label) this.userEdits.push(label);
      for (const id of affected(change.previous, change.command)) this.stale.set(id, label);
    }
    const locks = [...this.state.locks].every((id) => findNode(scene, id)) ? this.state.locks : new Set([...this.state.locks].filter((id) => findNode(scene, id)));
    this.set({
      scene,
      locks,
      preview: this.previewOver(scene),
      touch: this.touchOf(change),
      selection: sameList(alive, this.state.selection) ? this.state.selection : alive,
      undoLabel: this.history.entries.at(-1)?.label,
      redoLabel: this.history.undone.at(-1)?.label,
    });
  }

  /**
   * How a change is shown (see `EffectStyle`), and what it touched.
   * - The agent's edits get the full effect, and so does anything the user adds or removes.
   * - A single edit by the user eases over without drawing attention: they know what they changed.
   * - While the user is dragging a handle or scrubbing a number, nothing may lag behind their hand.
   * - Undo and redo are quiet, and a scene that was opened is simply there.
   */
  private touchOf(change: Change): Touch {
    const { scene, previous, command } = change;
    let style: EffectStyle;
    if (change.kind === "reset") style = "none";
    else if (change.kind !== "do") style = "quiet";
    else if (this.effectNext) style = this.effectNext;
    else if (change.source === "agent") style = "clear";
    else if (this.gesture) style = "none";
    else style = command && addsOrRemoves(command) ? "clear" : "ease";

    // Only worth working out when it will be shown: a drag changes the scene sixty times a second.
    const noticed = style === "clear" || style === "quiet";
    const touched = noticed && command ? new Set(touchedNodes(command)) : new Set<string>();
    return {
      stamp: ++this.touches,
      time: performance.now(),
      style,
      ids: [...touched].filter((id) => findNode(scene, id)),
      removed: noticed && scene.nodes !== previous.nodes ? Object.values(previous.nodes).filter((node) => !findNode(scene, node.id) && (node.parent === null || findNode(scene, node.parent) !== undefined)) : [],
      before: previous,
      landed: this.landing,
    };
  }

  private set(part: Partial<EditorState>): void {
    const next = { ...this.state, ...part };
    const keys = Object.keys(next) as (keyof EditorState)[];
    if (keys.every((key) => next[key] === this.state[key])) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}

/** What a script made by hand starts as: enough to show where code goes. */
const NEW_SCRIPT = `// Runs once when the game starts.

function update(dt) {
  // Runs every step of the game.
}
`;

const NO_LOCKS: ReadonlySet<string> = new Set();

/** The nodes a command reads or writes: what it changes, moves, removes, or puts something into. */
function affected(scene: Scene, command: Command): string[] {
  switch (command.type) {
    case "batch":
      return [...new Set(command.commands.flatMap((each) => affected(scene, each)))];
    case "update_node":
    case "remove_node":
      return [command.id];
    case "move_node":
      return command.parent === null ? [command.id] : [command.id, command.parent];
    case "insert_nodes":
      return command.parent !== null && findNode(scene, command.parent) ? [command.parent] : [];
    default:
      return [];
  }
}

/** The assets a command rewrites. */
function changedAssets(command: Command): string[] {
  if (command.type === "batch") return command.commands.flatMap(changedAssets);
  return command.type === "update_asset" ? [command.id] : [];
}

function removes(command: Command, id: string): boolean {
  if (command.type === "batch") return command.commands.some((each) => removes(each, id));
  return command.type === "remove_node" && command.id === id;
}

function addsOrRemoves(command: Command): boolean {
  if (command.type === "batch") return command.commands.some(addsOrRemoves);
  return command.type === "insert_nodes" || command.type === "remove_node";
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}
