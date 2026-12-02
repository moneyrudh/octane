// The built-in shapes. Each fits in a 1 x 1 x 1 box centred on the origin, so a node's scale
// is its size, and has few enough faces to read as low-poly once it is flat-shaded.

import { BoxGeometry, ConeGeometry, CylinderGeometry, PlaneGeometry, SphereGeometry, TorusGeometry, type BufferGeometry } from "three";
import type { PrimitiveShape } from "../scene/doc";

const build: Record<PrimitiveShape, () => BufferGeometry> = {
  box: () => new BoxGeometry(1, 1, 1),
  sphere: () => new SphereGeometry(0.5, 16, 10),
  cylinder: () => new CylinderGeometry(0.5, 0.5, 1, 16),
  cone: () => new ConeGeometry(0.5, 1, 16),
  // Lying flat, like a ring on a table.
  torus: () => new TorusGeometry(0.36, 0.14, 8, 20).rotateX(Math.PI / 2),
  // Lying flat and facing up, like a floor.
  plane: () => new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
};

const cache = new Map<PrimitiveShape, BufferGeometry>();

/** The geometry for a shape. One instance is shared by every node that uses it; never dispose it. */
export function primitiveGeometry(shape: PrimitiveShape): BufferGeometry {
  let geometry = cache.get(shape);
  if (!geometry) {
    geometry = build[shape]();
    cache.set(shape, geometry);
  }
  return geometry;
}

/** How far a shape's lowest point is below its origin, so that a new object can sit on the ground. */
export function primitiveBase(shape: PrimitiveShape): number {
  const geometry = primitiveGeometry(shape);
  geometry.computeBoundingBox();
  return Math.max(0, -geometry.boundingBox!.min.y);
}
