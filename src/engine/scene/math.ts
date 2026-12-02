// Transform maths for scene documents. Uses only the maths classes of Three.js (no
// rendering), so it runs anywhere, including tests and the agent's tools.
//
// A document stores a rotation as Euler angles in degrees, because that is what a person
// types and what a model writes. Three.js wants radians, and this is the one place that
// converts.

import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from "three";
import { findNode, type Scene, type Transform, type Vec3 } from "./doc";

const EULER_ORDER = "XYZ";

export function toQuaternion(rotation: Vec3, out = new Quaternion()): Quaternion {
  const [x, y, z] = rotation;
  return out.setFromEuler(new Euler(MathUtils.degToRad(x), MathUtils.degToRad(y), MathUtils.degToRad(z), EULER_ORDER));
}

/** The matrix that takes a node's own space to its parent's. */
export function localMatrix(transform: Transform, out = new Matrix4()): Matrix4 {
  return out.compose(new Vector3(...transform.position), toQuaternion(transform.rotation), new Vector3(...transform.scale));
}

/** The matrix that takes a node's own space to the scene's. The identity for `null`. */
export function worldMatrix(scene: Scene, id: string | null, out = new Matrix4()): Matrix4 {
  out.identity();
  for (let node = id === null ? undefined : findNode(scene, id); node; node = node.parent === null ? undefined : findNode(scene, node.parent)) {
    out.premultiply(localMatrix(node.transform));
  }
  return out;
}

/**
 * Splits a matrix back into a transform, rounded so that documents hold `1.5` and not
 * `1.4999999999999998`. A matrix with shear (a rotated child of an unevenly scaled parent)
 * has no exact transform; the shear is dropped.
 */
export function transformFromMatrix(matrix: Matrix4): Transform {
  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  matrix.decompose(position, quaternion, scale);
  const euler = new Euler().setFromQuaternion(quaternion, EULER_ORDER);
  return {
    position: [round(position.x, 4), round(position.y, 4), round(position.z, 4)],
    rotation: [round(MathUtils.radToDeg(euler.x), 2), round(MathUtils.radToDeg(euler.y), 2), round(MathUtils.radToDeg(euler.z), 2)],
    scale: [round(scale.x, 4), round(scale.y, 4), round(scale.z, 4)],
  };
}

/**
 * The same orientation as `rotation`, written with the angles closest to `reference`.
 *
 * Any orientation can be written as Euler angles in many ways: add 360 to an angle, or use
 * (x + 180, 180 - y, z + 180). Splitting a matrix always gives the one with y between -90 and
 * 90, so turning a box steadily about Y would read 80, 90, then suddenly (180, 80, 180).
 * Picking the nearest writing keeps the numbers a person sees moving smoothly: 80, 90, 100.
 */
export function eulerNear(rotation: Vec3, reference: Vec3): Vec3 {
  const [x, y, z] = rotation;
  const candidates: Vec3[] = [
    [x, y, z],
    [x + 180, 180 - y, z + 180],
  ];
  let best = candidates[0]!;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const wrapped = candidate.map((angle, i) => round(angle + 360 * Math.round((reference[i]! - angle) / 360), 2)) as [number, number, number];
    const distance = wrapped.reduce((sum, angle, i) => sum + Math.abs(angle - reference[i]!), 0);
    if (distance < bestDistance - 1e-6) {
      best = wrapped;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * The transform that keeps `id` exactly where it is in the scene once it is under `newParent`.
 * A parent squashed flat (a scale of 0) leaves no such transform; the node's own is returned.
 */
export function reparentTransform(scene: Scene, id: string, newParent: string | null): Transform {
  const world = worldMatrix(scene, id);
  const parent = worldMatrix(scene, newParent);
  if (!isInvertible(parent)) return findNode(scene, id)?.transform ?? transformFromMatrix(world);
  return transformFromMatrix(parent.invert().multiply(world));
}

/** False for a matrix that squashes space flat, as a scale of 0 does. Nothing can be converted back out of it. */
export function isInvertible(matrix: Matrix4): boolean {
  return Math.abs(matrix.determinant()) > 1e-12;
}

/** Where a node's origin is in the scene. */
export function worldPosition(scene: Scene, id: string): Vec3 {
  const position = new Vector3().setFromMatrixPosition(worldMatrix(scene, id));
  return [round(position.x, 4), round(position.y, 4), round(position.z, 4)];
}

export function round(value: number, places: number): number {
  const factor = 10 ** places;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded; // never -0, which would be saved as "-0"
}
