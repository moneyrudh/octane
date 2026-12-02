// Helpers shared by the scene tests. Not part of the app.

import { emptyScene, makeNode, type Scene, type SceneNode } from "./doc";

/**
 * Builds a scene from `id: parent` pairs, in order. Each node is named after its ID in upper
 * case: `tree({ a: null, b: "a" })` is a node A with one child B.
 */
export function tree(shape: Record<string, string | null>): Scene {
  const nodes: Record<string, SceneNode> = {};
  const roots: string[] = [];
  for (const [id, parent] of Object.entries(shape)) {
    nodes[id] = makeNode({ id, name: id.toUpperCase(), parent });
    if (parent === null) roots.push(id);
    else nodes[parent] = { ...nodes[parent]!, children: [...nodes[parent]!.children, id] };
  }
  return { ...emptyScene(), roots, nodes };
}
