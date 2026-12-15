// The scene written out as text for the model: one short line per object. Every line costs
// tokens on every call, so a line leaves out whatever is at its default.

import { allNodes, DEFAULT_BODY, findNode, subtree, type Scene, type SceneNode, type Vec3 } from "../../engine/scene/doc";
import { finishOf } from "../palette";
import type { Editor } from "../store";

/** The most objects listed before the rest are only counted. */
const MAX_LINES = 200;

/** What kind of thing a node is, in the words the tools use for `kind`. */
export function kindOf(node: SceneNode): string {
  if (node.mesh?.type === "primitive") return node.mesh.shape;
  if (node.mesh?.type === "model") return "model";
  if (node.light) return node.light.type === "directional" ? "sun" : "light";
  if (node.camera) return "camera";
  return "group";
}

/** One object on one line: `id "Name" kind` and then whatever is not at its default. */
export function describeNode(node: SceneNode): string {
  const { position, rotation, scale } = node.transform;
  const parts = [node.id, JSON.stringify(node.name), kindOf(node), `pos=${vector(position)}`];
  if (!isAll(rotation, 0)) parts.push(`rot=${vector(rotation)}`);
  if (!isAll(scale, 1)) parts.push(`scale=${vector(scale)}`);
  if (node.mesh?.type === "model") parts.push(`asset=${node.mesh.asset}`);
  if (node.mesh?.type === "primitive" && node.material) {
    const finish = finishOf(node.material);
    parts.push(`color=${node.material.color}`, finish ? `finish=${finish}` : `roughness=${number(node.material.roughness)} metalness=${number(node.material.metalness)}`);
  }
  if (node.light) parts.push(`color=${node.light.color}`, `intensity=${number(node.light.intensity)}`, `shadows=${node.light.castShadow ? "on" : "off"}`);
  if (node.camera) parts.push(`fov=${number(node.camera.fov)}`);
  if (node.body) {
    const { type, friction, bounce, sensor, lockRotation } = node.body;
    parts.push(`physics=${type}`);
    if (friction !== DEFAULT_BODY.friction) parts.push(`friction=${number(friction)}`);
    if (bounce !== DEFAULT_BODY.bounce) parts.push(`bounce=${number(bounce)}`);
    if (sensor) parts.push("sensor");
    if (lockRotation) parts.push("lock_rotation");
  }
  if (node.scripts?.length) parts.push(`scripts=[${node.scripts.map((use) => (Object.keys(use.props).length > 0 ? `${use.asset}${JSON.stringify(use.props)}` : use.asset)).join(", ")}]`);
  if (!node.visible) parts.push("hidden");
  return parts.join(" ");
}

/**
 * The objects of a scene as an indented list, parents above their children. With `root`,
 * only that object and what is inside it.
 */
export function describeNodes(scene: Scene, root?: string): string {
  const nodes = root === undefined ? allNodes(scene) : subtree(scene, root);
  if (nodes.length === 0) return "(no objects)";
  const lines = nodes.slice(0, MAX_LINES).map((node) => `${"  ".repeat(depthOf(scene, node, root))}- ${describeNode(node)}`);
  if (nodes.length > MAX_LINES) lines.push(`(${nodes.length - MAX_LINES} more objects not listed. Use get_scene with an id to read inside a group.)`);
  return lines.join("\n");
}

/** The whole scene: its settings, its objects and its models. */
export function describeScene(scene: Scene): string {
  const { background, ambient } = scene.environment;
  const assets = Object.values(scene.assets);
  const built = assets.filter((asset) => asset.type === "code");
  const scripts = assets.filter((asset) => asset.type === "script");
  const gravity = scene.environment.gravity;
  const imported = assets.filter((asset) => asset.type === "model");
  return [
    `Scene ${JSON.stringify(scene.name)}: background=${background} ambient_color=${ambient.color} ambient_intensity=${number(ambient.intensity)}${gravity === undefined ? "" : ` gravity=${number(gravity)}`}`,
    "Objects:",
    describeNodes(scene),
    ...(built.length > 0 ? [`Models you built (asset ids): ${built.map((asset) => `${asset.id} (${asset.name})`).join(", ")}`] : []),
    ...(scripts.length > 0 ? [`Scripts (asset ids): ${scripts.map((asset) => `${asset.id} (${asset.name})`).join(", ")}`] : []),
    ...(imported.length > 0 ? [`Models the user imported (asset ids): ${imported.map((asset) => `${asset.id} (${asset.name})`).join(", ")}`] : []),
  ].join("\n");
}

/**
 * What the model is told with each of the user's messages: the scene as it is at that
 * moment, and what the user has selected. The user edits by hand between messages, so this
 * is how the model finds out.
 */
export function editorState(editor: Editor): string {
  const { scene, selection } = editor.getState();
  const selected = selection.flatMap((id) => (findNode(scene, id) ? [id] : []));
  return ["<editor_state>", describeScene(scene), `Selected by the user: ${selected.length > 0 ? selected.join(", ") : "nothing"}`, "</editor_state>"].join("\n");
}

function depthOf(scene: Scene, node: SceneNode, root: string | undefined): number {
  let depth = 0;
  for (let current = node; current.id !== root && current.parent !== null; depth++) {
    const parent = findNode(scene, current.parent);
    if (!parent) break;
    current = parent;
  }
  return depth;
}

function isAll(vec: Vec3, value: number): boolean {
  return vec.every((part) => part === value);
}

function vector(vec: Vec3): string {
  return `[${vec.map(number).join(", ")}]`;
}

/** At most three decimal places, and no trailing zeros. */
function number(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}
