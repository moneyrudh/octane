// Joining and cutting solids: the three operations that treat shapes as lumps of material
// and not as surfaces. The work is done by three-bvh-csg; this file only carries our plain
// triangle lists in and out of it.

import { BufferAttribute, BufferGeometry } from "three";
// The full path, because the package's default entry for Node is a second, older-style copy
// of the library that loads a second copy of Three.js with it.
import { ADDITION, Brush, Evaluator, INTERSECTION, SUBTRACTION } from "three-bvh-csg/src/index.js";
import { withoutSlivers, type Solid } from "./solid";

export type Cut = "union" | "subtract" | "intersect";

const OPERATIONS = { union: ADDITION, subtract: SUBTRACTION, intersect: INTERSECTION } as const;

let evaluator: Evaluator | undefined;

/**
 * `a` joined with `b`, `a` with `b` cut out of it, or only the part where both are. Both
 * must be closed surfaces. Every part of the result keeps the color of the solid it came from.
 */
export function combine(a: Solid, b: Solid, cut: Cut): Solid {
  // With nothing on one side there is nothing to work out, and the library does not accept an empty shape.
  if (a.positions.length === 0) return cut === "union" ? b : a;
  if (b.positions.length === 0) return cut === "intersect" ? b : a;

  if (!evaluator) {
    evaluator = new Evaluator();
    evaluator.attributes = ["position", "normal", "color"];
    evaluator.useGroups = false;
  }
  const first = brush(a);
  const second = brush(b);
  try {
    const { geometry } = evaluator.evaluate(first, second, OPERATIONS[cut]);
    const flat = geometry.index ? geometry.toNonIndexed() : geometry;
    const positions = flat.getAttribute("position");
    const colors = flat.getAttribute("color");
    const result = { positions: new Float32Array(positions.array), colors: new Float32Array(colors.array) };
    if (flat !== geometry) flat.dispose();
    geometry.dispose();
    return withoutSlivers(result);
  } finally {
    first.geometry.dispose();
    second.geometry.dispose();
  }
}

function brush(solid: Solid): Brush {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(solid.positions, 3));
  geometry.setAttribute("color", new BufferAttribute(solid.colors, 3));
  geometry.computeVertexNormals();
  const made = new Brush(geometry);
  made.updateMatrixWorld();
  return made;
}
