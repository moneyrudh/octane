// The scene document: plain data that fully describes a scene. Three.js objects are built
// from it (see render/SceneView.ts), never the other way round.
//
// A document is never changed in place. Every edit makes a new document that shares its
// untouched parts with the old one. That keeps undo cheap, and lets a view find what changed
// by comparing references.

import { z } from "zod";

/** Bump this when the shape of a document changes, and migrate old documents on load. */
export const SCENE_VERSION = 1;

/**
 * IDs are keys in plain objects, so they must not collide with names every object already
 * has, such as `__proto__`. Starting with a letter or digit rules out the dangerous ones, and
 * `findNode` uses `Object.hasOwn` for the rest (`constructor`, `toString`).
 */
export const IdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "must be 1-64 letters, digits, _ or -");

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
export const ColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a color like "#ff8800"');

export const TransformSchema = z.strictObject({
  position: Vec3Schema,
  /** Euler angles in degrees, applied in X, Y, Z order. */
  rotation: Vec3Schema,
  scale: Vec3Schema,
});

export const BODY_TYPES = ["static", "dynamic", "kinematic"] as const;

export const PRIMITIVE_SHAPES = ["box", "sphere", "cylinder", "cone", "torus", "plane"] as const;

/** What a node draws. Every primitive fits in a 1 x 1 x 1 box; size comes from the node's scale. */
export const MeshSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("primitive"), shape: z.enum(PRIMITIVE_SHAPES) }),
  /** An imported model, or one made by a program. `asset` is a key in the document's `assets`. */
  z.strictObject({ type: z.literal("model"), asset: IdSchema }),
]);

/** The surface of a primitive. Models keep their own colors. */
export const MaterialSchema = z.strictObject({
  color: ColorSchema,
  roughness: z.number().min(0).max(1),
  metalness: z.number().min(0).max(1),
});

export const LightSchema = z.strictObject({
  /** A directional light shines along the node's forward (-Z) axis, like the sun. */
  type: z.enum(["directional", "point"]),
  color: ColorSchema,
  intensity: z.number().min(0),
  castShadow: z.boolean(),
});

/**
 * Makes a node take part in physics while the game is played. Its solid form is worked out
 * from what the node and the nodes inside it draw.
 */
export const BodySchema = z.strictObject({
  /**
   * - "static" never moves: ground, walls.
   * - "dynamic" is moved by gravity, pushes and collisions.
   * - "kinematic" is moved only by its script and pushes dynamic bodies out of its way: lifts, doors.
   */
  type: z.enum(BODY_TYPES),
  /** 0 slides like ice, 1 grips. */
  friction: z.number().min(0).max(2),
  /** 0 lands dead, 1 bounces back as high as it fell. */
  bounce: z.number().min(0).max(1),
  /** A sensor is passed through and only reports what touches it: a coin, a finish line. */
  sensor: z.boolean(),
  /** Keeps a dynamic body upright: a character that should not tip over. */
  lockRotation: z.boolean(),
});

/** A script attached to a node, with the settings this node gives it. `asset` is a key in the document's `assets`. */
export const ScriptUseSchema = z.strictObject({
  asset: IdSchema,
  props: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,31}$/), z.union([z.number(), z.string().max(200), z.boolean()])),
});

/** The view the game is played through. It looks along the node's forward (-Z) axis. The first one in the scene is used. */
export const CameraSchema = z.strictObject({
  /** The vertical angle of view, in degrees. */
  fov: z.number().min(10).max(120),
});

/** The most scripts one node may carry. */
export const MAX_SCRIPTS = 8;

export const NodeSchema = z.strictObject({
  id: IdSchema,
  name: z.string().min(1).max(100),
  /** `null` for a node at the top level. */
  parent: IdSchema.nullable(),
  /** In display order. Always consistent with the children's `parent`. */
  children: z.array(IdSchema),
  /** Relative to the parent. */
  transform: TransformSchema,
  /** A hidden node hides everything beneath it too. */
  visible: z.boolean(),
  mesh: MeshSchema.optional(),
  material: MaterialSchema.optional(),
  light: LightSchema.optional(),
  body: BodySchema.optional(),
  /** Run in order while the game is played. */
  scripts: z.array(ScriptUseSchema).max(MAX_SCRIPTS).optional(),
  camera: CameraSchema.optional(),
});

/** The longest script a document may hold, in characters. */
export const MAX_SCRIPT_CODE = 20_000;

/** The longest model program a document may hold, in characters. */
export const MAX_MODEL_CODE = 20_000;

/**
 * Something the nodes of a document share. Two kinds are drawn, and one is run:
 *
 * - "model": an imported file. The bytes are kept outside the document (see render/assets.ts),
 *   so the document stays small enough to copy, diff and send to a model.
 * - "code": a model made by a program (see engine/model). The program is the asset; the mesh
 *   is built from it whenever it is needed and is never stored.
 * - "script": JavaScript that gives a node its behaviour while the game is played (see
 *   engine/play). Nodes attach it through their `scripts`.
 */
export const AssetSchema = z.discriminatedUnion("type", [
  z.strictObject({
    id: IdSchema,
    name: z.string().min(1).max(200),
    type: z.literal("model"),
    format: z.enum(["glb", "gltf"]),
    /** Size of the file in bytes. */
    size: z.number().int().min(0),
  }),
  z.strictObject({
    id: IdSchema,
    name: z.string().min(1).max(200),
    type: z.literal("code"),
    code: z.string().min(1).max(MAX_MODEL_CODE),
  }),
  z.strictObject({
    id: IdSchema,
    name: z.string().min(1).max(200),
    type: z.literal("script"),
    code: z.string().min(1).max(MAX_SCRIPT_CODE),
  }),
]);

export const EnvironmentSchema = z.strictObject({
  background: ColorSchema,
  /** Light that reaches every surface, so nothing is fully black. */
  ambient: z.strictObject({ color: ColorSchema, intensity: z.number().min(0) }),
  /** How hard things are pulled down while the game is played. Left out, it is `DEFAULT_GRAVITY`. 0 is space. */
  gravity: z.number().min(0).max(100).optional(),
});

export const SceneSchema = z.strictObject({
  version: z.literal(SCENE_VERSION),
  name: z.string().min(1).max(100),
  /** Top-level nodes, in display order. */
  roots: z.array(IdSchema),
  nodes: z.record(IdSchema, NodeSchema),
  assets: z.record(IdSchema, AssetSchema),
  environment: EnvironmentSchema,
});

/** Makes every field, at every depth, read-only, so the compiler rejects edits in place. */
export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

export type Vec3 = DeepReadonly<z.infer<typeof Vec3Schema>>;
export type Transform = DeepReadonly<z.infer<typeof TransformSchema>>;
export type PrimitiveShape = (typeof PRIMITIVE_SHAPES)[number];
export type MeshComponent = DeepReadonly<z.infer<typeof MeshSchema>>;
export type Material = DeepReadonly<z.infer<typeof MaterialSchema>>;
export type Light = DeepReadonly<z.infer<typeof LightSchema>>;
export type BodyType = (typeof BODY_TYPES)[number];
export type Body = DeepReadonly<z.infer<typeof BodySchema>>;
export type ScriptUse = DeepReadonly<z.infer<typeof ScriptUseSchema>>;
export type Camera = DeepReadonly<z.infer<typeof CameraSchema>>;
export type SceneNode = DeepReadonly<z.infer<typeof NodeSchema>>;
export type Asset = DeepReadonly<z.infer<typeof AssetSchema>>;
export type Environment = DeepReadonly<z.infer<typeof EnvironmentSchema>>;
export type Scene = DeepReadonly<z.infer<typeof SceneSchema>>;

export const IDENTITY: Transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };

export const DEFAULT_MATERIAL: Material = { color: "#c9ccd3", roughness: 0.8, metalness: 0 };

export const DEFAULT_BODY: Body = { type: "dynamic", friction: 0.6, bounce: 0, sensor: false, lockRotation: false };

export const DEFAULT_CAMERA: Camera = { fov: 55 };

/** Earth's, in units per second squared. */
export const DEFAULT_GRAVITY = 9.81;

export const DEFAULT_ENVIRONMENT: Environment = {
  background: "#1b1d22",
  ambient: { color: "#ffffff", intensity: 0.9 },
};

export function emptyScene(name = "Untitled"): Scene {
  return { version: SCENE_VERSION, name, roots: [], nodes: {}, assets: {}, environment: DEFAULT_ENVIRONMENT };
}

/** Fills in everything a node needs beyond its ID and name. */
export function makeNode(fields: Pick<SceneNode, "id" | "name"> & Partial<SceneNode>): SceneNode {
  return { parent: null, children: [], transform: IDENTITY, visible: true, ...fields };
}

/** What a new project opens with: a ground, a box and a sun. */
export function starterScene(): Scene {
  const nodes: SceneNode[] = [
    makeNode({
      id: "sun",
      name: "Sun",
      transform: { position: [6, 10, 4], rotation: [-55, 35, 0], scale: [1, 1, 1] },
      light: { type: "directional", color: "#fff4e0", intensity: 2.2, castShadow: true },
    }),
    makeNode({
      id: "ground",
      name: "Ground",
      transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [24, 1, 24] },
      mesh: { type: "primitive", shape: "plane" },
      material: { color: "#5f7a5a", roughness: 1, metalness: 0 },
    }),
    makeNode({
      id: "box",
      name: "Box",
      transform: { position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      mesh: { type: "primitive", shape: "box" },
      material: { color: "#4f8fe6", roughness: 0.7, metalness: 0 },
    }),
  ];
  return {
    ...emptyScene(),
    roots: nodes.map((node) => node.id),
    nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
  };
}

// ---------------------------------------------------------------------------
// Reading a document
// ---------------------------------------------------------------------------

export function findNode(scene: Scene, id: string): SceneNode | undefined {
  return Object.hasOwn(scene.nodes, id) ? scene.nodes[id] : undefined;
}

export function findAsset(scene: Scene, id: string): Asset | undefined {
  return Object.hasOwn(scene.assets, id) ? scene.assets[id] : undefined;
}

/** The IDs under `parent`, or the top-level IDs for `null`. Empty if `parent` does not exist. */
export function childrenOf(scene: Scene, parent: string | null): readonly string[] {
  return parent === null ? scene.roots : (findNode(scene, parent)?.children ?? []);
}

/** `id` and everything beneath it, parents before their children. Empty if `id` does not exist. */
export function subtree(scene: Scene, id: string): SceneNode[] {
  const found: SceneNode[] = [];
  const visit = (nodeId: string) => {
    const node = findNode(scene, nodeId);
    if (!node) return;
    found.push(node);
    node.children.forEach(visit);
  };
  visit(id);
  return found;
}

/** Every node in display order: top to bottom as a tree view would list them. */
export function allNodes(scene: Scene): SceneNode[] {
  return scene.roots.flatMap((id) => subtree(scene, id));
}

/** True if `ancestor` is `id` itself or somewhere above it. */
export function isSelfOrAncestor(scene: Scene, ancestor: string, id: string): boolean {
  for (let current = findNode(scene, id); current; current = parentOf(scene, current)) {
    if (current.id === ancestor) return true;
  }
  return false;
}

function parentOf(scene: Scene, node: SceneNode): SceneNode | undefined {
  return node.parent === null ? undefined : findNode(scene, node.parent);
}

/**
 * Drops IDs that do not exist and IDs whose ancestor is also in the list. Moving or deleting
 * a parent already affects its children, so acting on both would do the work twice.
 */
export function topLevelOnly(scene: Scene, ids: readonly string[]): string[] {
  const chosen = new Set(ids);
  return [...chosen].filter((id) => {
    const node = findNode(scene, id);
    if (!node) return false;
    for (let above = parentOf(scene, node); above; above = parentOf(scene, above)) {
      if (chosen.has(above.id)) return false;
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// Making new things
// ---------------------------------------------------------------------------

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/**
 * A short random ID that `taken` does not already use. Short matters: IDs are shown to the
 * model, and every character of every ID costs tokens on every call.
 */
export function newId(taken: (id: string) => boolean): string {
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    const id = Array.from(bytes, (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join("");
    if (!taken(id)) return id;
  }
}

/** `base` if no node has that name, otherwise `base 2`, `base 3` and so on. */
export function uniqueName(scene: Scene, base: string): string {
  const names = new Set(Object.values(scene.nodes).map((node) => node.name));
  if (!names.has(base)) return base;
  for (let count = 2; ; count++) {
    const name = `${base} ${count}`;
    if (!names.has(name)) return name;
  }
}

/**
 * A copy of `id` and everything beneath it, with fresh IDs, ready for an `insert_nodes`
 * command. Only the top node is renamed.
 */
export function copySubtree(scene: Scene, id: string): SceneNode[] {
  const originals = subtree(scene, id);
  const ids = new Map<string, string>();
  for (const node of originals) {
    ids.set(node.id, newId((candidate) => findNode(scene, candidate) !== undefined || [...ids.values()].includes(candidate)));
  }
  return originals.map((node, index) => ({
    ...node,
    id: ids.get(node.id)!,
    name: index === 0 ? uniqueName(scene, node.name.replace(/ \d+$/, "")) : node.name,
    parent: index === 0 ? null : ids.get(node.parent!)!,
    children: node.children.map((child) => ids.get(child)!),
  }));
}

// ---------------------------------------------------------------------------
// Checking a document
// ---------------------------------------------------------------------------

/**
 * The rules a document must follow beyond the shape the schema checks. Returns one line per
 * broken rule; an empty list means the document is sound.
 */
export function sceneProblems(scene: Scene): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();

  const visit = (id: string, parent: string | null) => {
    const node = findNode(scene, id);
    const where = parent === null ? "the top level" : `"${parent}"`;
    if (!node) return void problems.push(`${where} lists "${id}", which does not exist`);
    if (seen.has(id)) return void problems.push(`"${id}" is listed more than once`);
    seen.add(id);
    if (node.parent !== parent) problems.push(`"${id}" is listed under ${where} but says its parent is ${String(node.parent)}`);
    node.children.forEach((child) => visit(child, id));
  };
  scene.roots.forEach((id) => visit(id, null));

  for (const [key, node] of Object.entries(scene.nodes)) {
    if (node.id !== key) problems.push(`the node stored as "${key}" has the ID "${node.id}"`);
    // Covers nodes nobody lists, and loops, which can never be reached from the top level.
    if (!seen.has(key)) problems.push(`"${key}" is not reachable from the top level`);
    for (const problem of assetProblems(scene, node)) problems.push(problem);
  }
  for (const [key, asset] of Object.entries(scene.assets)) {
    if (asset.id !== key) problems.push(`the asset stored as "${key}" has the ID "${asset.id}"`);
  }
  return problems;
}

/**
 * What is wrong with the assets a node refers to, one line each: a model it draws or a
 * script it runs that does not exist, or is not the kind of asset that can be used that way.
 */
export function assetProblems(scene: Scene, node: SceneNode): string[] {
  const problems: string[] = [];
  if (node.mesh?.type === "model") {
    const asset = findAsset(scene, node.mesh.asset);
    if (!asset) problems.push(`"${node.id}" uses the asset "${node.mesh.asset}", which does not exist`);
    else if (asset.type === "script") problems.push(`"${node.id}" draws the asset "${asset.id}", which is a script and not a model`);
  }
  for (const use of node.scripts ?? []) {
    const asset = findAsset(scene, use.asset);
    if (!asset) problems.push(`"${node.id}" runs the script "${use.asset}", which does not exist`);
    else if (asset.type !== "script") problems.push(`"${node.id}" runs the asset "${asset.id}", which is a model and not a script`);
  }
  return problems;
}

/** The IDs of the nodes that draw or run an asset. */
export function usersOf(scene: Scene, assetId: string): string[] {
  return Object.values(scene.nodes).flatMap((node) =>
    (node.mesh?.type === "model" && node.mesh.asset === assetId) || node.scripts?.some((use) => use.asset === assetId) ? [node.id] : [],
  );
}

/** Reads a document from untrusted data, such as a saved file. Throws if it is not sound. */
export function parseScene(value: unknown): Scene {
  const parsed = SceneSchema.safeParse(value);
  if (!parsed.success) throw new Error(`Not a scene this build can read:\n${z.prettifyError(parsed.error)}`);
  const problems = sceneProblems(parsed.data);
  if (problems.length > 0) throw new Error(`The scene is inconsistent: ${problems.join("; ")}`);
  return parsed.data;
}
