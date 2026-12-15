// Measuring a scene document for the eval checks: where things are and how big, worked out
// from the document alone, with no renderer.

import { Vector3 } from "three";
import { findNode, subtree, type PrimitiveShape, type Scene, type SceneNode } from "../engine/scene/doc";
import { worldMatrix } from "../engine/scene/math";

export interface Box {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/** Half the size of each shape at scale 1. Most fill the unit box; a torus and a plane are flatter. */
const HALF: Record<PrimitiveShape, readonly [number, number, number]> = {
  box: [0.5, 0.5, 0.5],
  sphere: [0.5, 0.5, 0.5],
  cylinder: [0.5, 0.5, 0.5],
  cone: [0.5, 0.5, 0.5],
  torus: [0.5, 0.14, 0.5],
  plane: [0.5, 0, 0.5],
};

/**
 * The box around a node and everything inside it, in scene space. It is the box around each
 * shape's own box, so it is a little generous for round and rotated shapes, which suits
 * checks that allow some slack anyway. A node with nothing to draw counts as a point.
 * @param modelBox the box around a model in its own space, for nodes that draw one
 */
export function boundsOf(scene: Scene, id: string, modelBox?: (assetId: string) => Box | undefined): Box {
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  const corner = new Vector3();
  for (const node of subtree(scene, id)) {
    const matrix = worldMatrix(scene, node.id);
    if (!node.mesh && node.children.length > 0) continue; // a group is as big as what is in it
    const [x, y, z] = node.mesh?.type === "primitive" ? HALF[node.mesh.shape] : node.mesh ? HALF.box : [0, 0, 0];
    // A model has a box of its own, which need not be centred. Without one it counts as a unit box.
    const own = node.mesh?.type === "model" ? modelBox?.(node.mesh.asset) : undefined;
    const low = own?.min ?? [-x, -y, -z];
    const high = own?.max ?? [x, y, z];
    for (const sx of [0, 1]) for (const sy of [0, 1]) for (const sz of [0, 1]) {
      corner.set(sx ? high[0] : low[0], sy ? high[1] : low[1], sz ? high[2] : low[2]).applyMatrix4(matrix);
      min.min(corner);
      max.max(corner);
    }
  }
  if (!findNode(scene, id) || min.x === Infinity) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min: [min.x, min.y, min.z], max: [max.x, max.y, max.z] };
}

export function centreOf(box: Box): [number, number, number] {
  return [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
}

export function sizeOf(box: Box): [number, number, number] {
  return [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]];
}

export function hasShape(node: SceneNode, shape: PrimitiveShape): boolean {
  return node.mesh?.type === "primitive" && node.mesh.shape === shape;
}

/** "#ff8800" as [255, 136, 0]. */
export function rgb(color: string): [number, number, number] {
  const value = parseInt(color.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}
