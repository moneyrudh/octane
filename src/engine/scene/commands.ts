// Commands: the only way a scene document changes. A command is plain data, so it can be
// logged, replayed and sent by the agent as a tool call. Manual edits in the editor and the
// agent's edits both go through `applyCommand`.
//
// Applying a command never changes the document it was given. It returns a new document and
// the command that undoes the change. A command that cannot be applied throws a
// `CommandError` and changes nothing, however far through a batch it got.

import { z } from "zod";
import {
  AssetSchema,
  BodySchema,
  CameraSchema,
  EnvironmentSchema,
  IdSchema,
  LightSchema,
  MAX_MODEL_CODE,
  MAX_SCRIPTS,
  MaterialSchema,
  MeshSchema,
  NodeSchema,
  ScriptUseSchema,
  TransformSchema,
  assetProblems,
  childrenOf,
  findAsset,
  findNode,
  isSelfOrAncestor,
  subtree,
  usersOf,
  type Asset,
  type DeepReadonly,
  type Scene,
  type SceneNode,
} from "./doc";

/** The fields of a node a command may change. A field left out is left alone. */
export const NodePatchSchema = z
  .strictObject({
    name: NodeSchema.shape.name,
    visible: z.boolean(),
    /** Each of position, rotation and scale is replaced whole. */
    transform: TransformSchema.partial(),
    /** A component is replaced whole. `null` removes it. */
    mesh: MeshSchema.nullable(),
    material: MaterialSchema.nullable(),
    light: LightSchema.nullable(),
    body: BodySchema.nullable(),
    /** The whole list. `null` or an empty list removes every script. */
    scripts: z.array(ScriptUseSchema).max(MAX_SCRIPTS).nullable(),
    camera: CameraSchema.nullable(),
  })
  .partial();

export const ScenePatchSchema = z
  .strictObject({
    name: z.string().min(1).max(100),
    /** `gravity: null` goes back to the default. */
    environment: EnvironmentSchema.partial().extend({ gravity: EnvironmentSchema.shape.gravity.nullable() }),
  })
  .partial();

export const AssetPatchSchema = z.strictObject({ name: z.string().min(1).max(200), code: z.string().min(1).max(MAX_MODEL_CODE) }).partial();

export type NodePatch = DeepReadonly<z.infer<typeof NodePatchSchema>>;
export type AssetPatch = DeepReadonly<z.infer<typeof AssetPatchSchema>>;
export type ScenePatch = DeepReadonly<z.infer<typeof ScenePatchSchema>>;

export type Command =
  /**
   * Adds a node and everything beneath it. `nodes` lists the top node first and every parent
   * before its children. The caller chooses the IDs, so that replaying a command gives the
   * same document. `index` is the position among the new siblings; left out, it means last.
   */
  | { readonly type: "insert_nodes"; readonly nodes: readonly SceneNode[]; readonly parent: string | null; readonly index?: number }
  /** Removes a node and everything beneath it. */
  | { readonly type: "remove_node"; readonly id: string }
  /**
   * Moves a node under another parent, or to another position under the same one. `index` is
   * the position among its new siblings, counted without the node itself. The node's own
   * transform is not changed, so under a new parent it may appear to jump; see
   * `reparentTransform` in math.ts.
   */
  | { readonly type: "move_node"; readonly id: string; readonly parent: string | null; readonly index?: number }
  | { readonly type: "update_node"; readonly id: string; readonly patch: NodePatch }
  | { readonly type: "add_asset"; readonly asset: Asset }
  /** Renames an asset, or replaces the code of a script or of a model made by a program. Every node that uses it follows. */
  | { readonly type: "update_asset"; readonly id: string; readonly patch: AssetPatch }
  /** Fails while any node still uses the asset. */
  | { readonly type: "remove_asset"; readonly id: string }
  | { readonly type: "update_scene"; readonly patch: ScenePatch }
  /** Several commands applied as one: all of them, or none. */
  | { readonly type: "batch"; readonly commands: readonly Command[] };

const index = z.number().int().min(0).optional();

export const CommandSchema: z.ZodType<Command> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("insert_nodes"), nodes: z.array(NodeSchema).min(1), parent: IdSchema.nullable(), index }),
    z.strictObject({ type: z.literal("remove_node"), id: IdSchema }),
    z.strictObject({ type: z.literal("move_node"), id: IdSchema, parent: IdSchema.nullable(), index }),
    z.strictObject({ type: z.literal("update_node"), id: IdSchema, patch: NodePatchSchema }),
    z.strictObject({ type: z.literal("add_asset"), asset: AssetSchema }),
    z.strictObject({ type: z.literal("update_asset"), id: IdSchema, patch: AssetPatchSchema }),
    z.strictObject({ type: z.literal("remove_asset"), id: IdSchema }),
    z.strictObject({ type: z.literal("update_scene"), patch: ScenePatchSchema }),
    z.strictObject({ type: z.literal("batch"), commands: z.array(CommandSchema) }),
  ]),
);

/** A command that cannot be applied. The message is written for whoever sent it, model or person. */
export class CommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommandError";
  }
}

export interface Applied {
  /** The document after the command. The very same object as before if nothing changed. */
  readonly scene: Scene;
  /** Applied to `scene`, this gives back the document from before. */
  readonly inverse: Command;
}

export function applyCommand(scene: Scene, command: Command): Applied {
  const parsed = CommandSchema.safeParse(command);
  if (!parsed.success) throw new CommandError(`Invalid command:\n${z.prettifyError(parsed.error)}`);
  const draft = new Draft(scene);
  const inverse = run(draft, parsed.data);
  return { scene: draft.finish(), inverse };
}

/** A short name for what a command does, for the undo menu and the event log. */
export function describeCommand(command: Command): string {
  switch (command.type) {
    case "insert_nodes":
      return `Add ${command.nodes[0]?.name ?? "node"}`;
    case "remove_node":
      return "Delete";
    case "move_node":
      return "Move in tree";
    case "update_node":
      return `Edit ${Object.keys(command.patch).join(", ") || "node"}`;
    case "add_asset":
      return `Import ${command.asset.name}`;
    case "update_asset":
      return "Edit model";
    case "remove_asset":
      return "Remove asset";
    case "update_scene":
      return "Edit scene";
    case "batch":
      return command.commands.length === 1 ? describeCommand(command.commands[0]!) : "Edit";
  }
}

/** The IDs of the nodes a command adds or changes, in the order it names them. */
export function touchedNodes(command: Command): string[] {
  switch (command.type) {
    case "insert_nodes":
      return [command.nodes[0]!.id];
    case "move_node":
    case "update_node":
      return [command.id];
    case "batch":
      return [...new Set(command.commands.flatMap(touchedNodes))];
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// The working copy a command is applied to
// ---------------------------------------------------------------------------

type Writable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * A scene being edited. It copies a part of the document the first time that part is
 * written, and after that changes its own copy, so a batch of a thousand commands copies the
 * node table once and not a thousand times.
 */
class Draft {
  private readonly scene: Writable<Scene>;
  private ownsNodes = false;
  private ownsAssets = false;
  private changed = false;

  constructor(private readonly base: Scene) {
    this.scene = { ...base };
  }

  get now(): Scene {
    return this.scene;
  }

  finish(): Scene {
    return this.changed ? this.scene : this.base;
  }

  node(id: string): SceneNode {
    const node = findNode(this.scene, id);
    if (!node) throw new CommandError(`There is no node with the ID "${id}".`);
    return node;
  }

  putNode(node: SceneNode): void {
    this.nodes()[node.id] = node;
  }

  dropNode(id: string): void {
    delete this.nodes()[id];
  }

  setChildren(parent: string | null, children: readonly string[]): void {
    this.changed = true;
    if (parent === null) this.scene.roots = children;
    else this.putNode({ ...this.node(parent), children });
  }

  putAsset(asset: Asset): void {
    this.assets()[asset.id] = asset;
  }

  dropAsset(id: string): void {
    delete this.assets()[id];
  }

  set<K extends "name" | "environment">(key: K, value: Scene[K]): void {
    this.changed = true;
    this.scene[key] = value;
  }

  private nodes(): Record<string, SceneNode> {
    this.changed = true;
    if (!this.ownsNodes) {
      this.scene.nodes = { ...this.scene.nodes };
      this.ownsNodes = true;
    }
    return this.scene.nodes;
  }

  private assets(): Record<string, Asset> {
    this.changed = true;
    if (!this.ownsAssets) {
      this.scene.assets = { ...this.scene.assets };
      this.ownsAssets = true;
    }
    return this.scene.assets;
  }
}

// ---------------------------------------------------------------------------
// One function per command. Each checks everything before it writes anything, and returns
// the command that undoes it.
// ---------------------------------------------------------------------------

function run(draft: Draft, command: Command): Command {
  switch (command.type) {
    case "insert_nodes":
      return insertNodes(draft, command);
    case "remove_node":
      return removeNode(draft, command.id);
    case "move_node":
      return moveNode(draft, command);
    case "update_node":
      return updateNode(draft, command.id, command.patch);
    case "add_asset":
      return addAsset(draft, command.asset);
    case "update_asset":
      return updateAsset(draft, command.id, command.patch);
    case "remove_asset":
      return removeAsset(draft, command.id);
    case "update_scene":
      return updateScene(draft, command.patch);
    case "batch": {
      const inverses = command.commands.map((step) => run(draft, step));
      return { type: "batch", commands: inverses.reverse() };
    }
  }
}

function insertNodes(draft: Draft, command: Extract<Command, { type: "insert_nodes" }>): Command {
  const scene = draft.now;
  const top = command.nodes[0]!;
  const incoming = new Map<string, SceneNode>();
  for (const node of command.nodes) {
    if (incoming.has(node.id)) throw new CommandError(`The ID "${node.id}" appears twice in the nodes to add.`);
    if (findNode(scene, node.id)) throw new CommandError(`A node with the ID "${node.id}" already exists. Choose another ID.`);
    const problem = assetProblems(scene, node)[0];
    if (problem) throw new CommandError(`${problem}.`);
    incoming.set(node.id, node);
  }

  // The new nodes must form one tree under the first node: walking down from it through
  // `children` has to reach every node exactly once, and each child has to name its parent.
  const reached = new Set<string>([top.id]);
  const walk = (node: SceneNode) => {
    for (const childId of node.children) {
      const child = incoming.get(childId);
      if (!child) throw new CommandError(`"${node.id}" lists the child "${childId}", which is not among the nodes to add.`);
      if (reached.has(childId)) throw new CommandError(`"${childId}" is listed as a child more than once.`);
      if (child.parent !== node.id) throw new CommandError(`"${childId}" is listed under "${node.id}" but names "${String(child.parent)}" as its parent.`);
      reached.add(childId);
      walk(child);
    }
  };
  walk(top);
  const stray = command.nodes.find((node) => !reached.has(node.id));
  if (stray) throw new CommandError(`"${stray.id}" is not beneath "${top.id}". Add one tree per command.`);

  const siblings = siblingsOf(draft, command.parent);
  const at = position(command.index, siblings.length);

  for (const node of command.nodes) draft.putNode(node === top ? { ...node, parent: command.parent } : node);
  draft.setChildren(command.parent, siblings.toSpliced(at, 0, top.id));
  return { type: "remove_node", id: top.id };
}

function removeNode(draft: Draft, id: string): Command {
  const node = draft.node(id);
  const removed = subtree(draft.now, id);
  const siblings = childrenOf(draft.now, node.parent);
  const at = siblings.indexOf(id);

  for (const each of removed) draft.dropNode(each.id);
  draft.setChildren(node.parent, siblings.toSpliced(at, 1));
  return { type: "insert_nodes", nodes: removed, parent: node.parent, index: at };
}

function moveNode(draft: Draft, command: Extract<Command, { type: "move_node" }>): Command {
  const node = draft.node(command.id);
  if (command.parent !== null && isSelfOrAncestor(draft.now, command.id, command.parent)) {
    throw new CommandError(`"${command.id}" cannot be moved inside itself or one of its own descendants.`);
  }
  const oldSiblings = childrenOf(draft.now, node.parent);
  const from = oldSiblings.indexOf(command.id);
  const undo: Command = { type: "move_node", id: command.id, parent: node.parent, index: from };

  const sameParent = command.parent === node.parent;
  const without = oldSiblings.toSpliced(from, 1);
  const newSiblings = sameParent ? without : siblingsOf(draft, command.parent);
  const to = position(command.index, newSiblings.length);
  if (sameParent && to === from) return undo;

  if (!sameParent) {
    draft.setChildren(node.parent, without);
    draft.putNode({ ...node, parent: command.parent });
  }
  draft.setChildren(command.parent, newSiblings.toSpliced(to, 0, command.id));
  return undo;
}

function updateNode(draft: Draft, id: string, patch: NodePatch): Command {
  const node = draft.node(id);
  const next: Writable<SceneNode> = { ...node };
  // The undo patch names every field the patch names, changed or not. History relies on
  // that when it merges a stream of edits: the first undo patch must cover them all.
  const undo: Writable<NodePatch> = {};
  let changed = false;

  if (patch.name !== undefined) {
    undo.name = node.name;
    changed ||= patch.name !== node.name;
    next.name = patch.name;
  }
  if (patch.visible !== undefined) {
    undo.visible = node.visible;
    changed ||= patch.visible !== node.visible;
    next.visible = patch.visible;
  }
  if (patch.transform) {
    const before: Writable<NonNullable<NodePatch["transform"]>> = {};
    for (const part of ["position", "rotation", "scale"] as const) {
      const value = patch.transform[part];
      if (value === undefined) continue;
      before[part] = node.transform[part];
      if (same(value, node.transform[part])) continue;
      changed = true;
      next.transform = { ...next.transform, [part]: value };
    }
    undo.transform = before;
  }
  for (const part of ["mesh", "material", "light", "body", "scripts", "camera"] as const) {
    // No scripts is written as no list at all, so that a node is the same whichever way it got there.
    const value = part === "scripts" && patch.scripts?.length === 0 ? null : patch[part];
    if (value === undefined) continue;
    // TypeScript cannot follow which component `part` names, so each is spelled out.
    if (part === "mesh") undo.mesh = node.mesh ?? null;
    if (part === "material") undo.material = node.material ?? null;
    if (part === "light") undo.light = node.light ?? null;
    if (part === "body") undo.body = node.body ?? null;
    if (part === "scripts") undo.scripts = node.scripts ?? null;
    if (part === "camera") undo.camera = node.camera ?? null;
    if (same(value, node[part] ?? null)) continue;
    changed = true;
    if (value === null) delete next[part];
    else Object.assign(next, { [part]: value });
  }
  const problem = changed ? assetProblems(draft.now, next)[0] : undefined;
  if (problem) throw new CommandError(`${problem}.`);

  if (changed) draft.putNode(next);
  return { type: "update_node", id, patch: undo };
}

function addAsset(draft: Draft, asset: Asset): Command {
  if (findAsset(draft.now, asset.id)) throw new CommandError(`An asset with the ID "${asset.id}" already exists.`);
  draft.putAsset(asset);
  return { type: "remove_asset", id: asset.id };
}

function updateAsset(draft: Draft, id: string, patch: AssetPatch): Command {
  const asset = findAsset(draft.now, id);
  if (!asset) throw new CommandError(`There is no asset with the ID "${id}".`);
  if (patch.code !== undefined && asset.type === "model") throw new CommandError(`"${asset.name}" is an imported file, so it has no code to change.`);
  const before: { name?: string; code?: string } = {};
  let next = asset;
  if (patch.name !== undefined && patch.name !== asset.name) {
    before.name = asset.name;
    next = { ...next, name: patch.name };
  }
  if (patch.code !== undefined && next.type !== "model" && patch.code !== next.code) {
    before.code = next.code;
    next = { ...next, code: patch.code };
  }
  if (next !== asset) draft.putAsset(next);
  return { type: "update_asset", id, patch: before };
}

function removeAsset(draft: Draft, id: string): Command {
  const asset = findAsset(draft.now, id);
  if (!asset) throw new CommandError(`There is no asset with the ID "${id}".`);
  const users = usersOf(draft.now, id).map((user) => findNode(draft.now, user)!);
  if (users.length > 0) {
    const names = users.slice(0, 3).map((node) => `"${node.name}"`).join(", ");
    throw new CommandError(`"${asset.name}" is still used by ${names}${users.length > 3 ? ` and ${users.length - 3} more` : ""}. Remove those first.`);
  }
  draft.dropAsset(id);
  return { type: "add_asset", asset };
}

function updateScene(draft: Draft, patch: ScenePatch): Command {
  const scene = draft.now;
  const undo: Writable<ScenePatch> = {};
  if (patch.name !== undefined) {
    undo.name = scene.name;
    if (patch.name !== scene.name) draft.set("name", patch.name);
  }
  if (patch.environment) {
    const before: Writable<NonNullable<ScenePatch["environment"]>> = {};
    let environment = scene.environment;
    if (patch.environment.background !== undefined) {
      before.background = environment.background;
      if (patch.environment.background !== environment.background) environment = { ...environment, background: patch.environment.background };
    }
    if (patch.environment.ambient !== undefined) {
      before.ambient = environment.ambient;
      if (!same(patch.environment.ambient, environment.ambient)) environment = { ...environment, ambient: patch.environment.ambient };
    }
    if (patch.environment.gravity !== undefined) {
      before.gravity = environment.gravity ?? null;
      if (patch.environment.gravity !== (environment.gravity ?? null)) {
        environment = { background: environment.background, ambient: environment.ambient, ...(patch.environment.gravity !== null && { gravity: patch.environment.gravity }) };
      }
    }
    undo.environment = before;
    if (environment !== scene.environment) draft.set("environment", environment);
  }
  return { type: "update_scene", patch: undo };
}

function siblingsOf(draft: Draft, parent: string | null): readonly string[] {
  if (parent !== null) draft.node(parent); // throws if the parent does not exist
  return childrenOf(draft.now, parent);
}

/** Where to insert among `count` siblings. */
function position(index: number | undefined, count: number): number {
  if (index === undefined) return count;
  if (index > count) throw new CommandError(`Position ${index} is out of range: there are ${count} siblings, so the last position is ${count}.`);
  return index;
}

/** Deep equality for the small plain values a patch holds. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}
