// A solid: the surface of a shape as a plain list of triangles, each corner with its own
// position and color. Nothing is shared between triangles, which is what flat, low-poly
// shading wants, and it keeps every operation a simple pass over two arrays.
//
// Solids are never changed in place. Every function here returns a new one.

import { Color, Matrix4, Vector3 } from "three";

export interface Solid {
  /** Nine numbers per triangle: x, y, z of each corner. Corners run anticlockwise seen from outside. */
  readonly positions: Float32Array;
  /** Nine numbers per triangle: red, green, blue of each corner, in the linear color space Three.js works in. */
  readonly colors: Float32Array;
}

export type Point = readonly [number, number, number];

export interface Bounds {
  readonly min: Point;
  readonly max: Point;
}

/** The color of a shape that was never given one. */
export const DEFAULT_COLOR = "#c9ccd3";

export const EMPTY: Solid = { positions: new Float32Array(0), colors: new Float32Array(0) };

/** A solid from a list of triangles, in one color. */
export function solidOf(triangles: readonly (readonly [Point, Point, Point])[], color = DEFAULT_COLOR): Solid {
  const positions = new Float32Array(triangles.length * 9);
  triangles.forEach((triangle, t) => triangle.forEach((corner, c) => positions.set(corner, t * 9 + c * 3)));
  return paint({ positions, colors: new Float32Array(positions.length) }, color);
}

export function triangleCount(solid: Solid): number {
  return solid.positions.length / 9;
}

export function paint(solid: Solid, color: string): Solid {
  const { r, g, b } = new Color(color);
  const colors = new Float32Array(solid.positions.length);
  for (let i = 0; i < colors.length; i += 3) {
    colors[i] = r;
    colors[i + 1] = g;
    colors[i + 2] = b;
  }
  return { positions: solid.positions, colors };
}

export function merge(solids: readonly Solid[]): Solid {
  if (solids.length === 1) return solids[0]!;
  const length = solids.reduce((sum, solid) => sum + solid.positions.length, 0);
  const positions = new Float32Array(length);
  const colors = new Float32Array(length);
  let offset = 0;
  for (const solid of solids) {
    positions.set(solid.positions, offset);
    colors.set(solid.colors, offset);
    offset += solid.positions.length;
  }
  return { positions, colors };
}

/** Moves every corner by a matrix. A matrix that mirrors turns the surface inside out, so the corners are put back in order. */
export function transform(solid: Solid, matrix: Matrix4): Solid {
  const positions = new Float32Array(solid.positions.length);
  const point = new Vector3();
  for (let i = 0; i < positions.length; i += 3) {
    point.fromArray(solid.positions, i).applyMatrix4(matrix);
    point.toArray(positions, i);
  }
  const moved = { positions, colors: solid.colors };
  return matrix.determinant() < 0 ? flip(moved) : moved;
}

/** Turns the surface inside out by reversing the corners of every triangle. */
export function flip(solid: Solid): Solid {
  const positions = solid.positions.slice();
  const colors = solid.colors.slice();
  for (const array of [positions, colors]) {
    for (let i = 0; i < array.length; i += 9) {
      for (let k = 0; k < 3; k++) {
        const kept = array[i + 3 + k]!;
        array[i + 3 + k] = array[i + 6 + k]!;
        array[i + 6 + k] = kept;
      }
    }
  }
  return { positions, colors };
}

/** The box around a solid, or undefined if it has no triangles. */
export function boundsOf(solid: Solid): Bounds | undefined {
  if (solid.positions.length === 0) return undefined;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < solid.positions.length; i++) {
    const value = solid.positions[i]!;
    const axis = i % 3;
    if (value < min[axis]!) min[axis] = value;
    if (value > max[axis]!) max[axis] = value;
  }
  return { min: min as unknown as Point, max: max as unknown as Point };
}

/**
 * The space a closed solid takes up. Negative if the surface is inside out. Parts that
 * overlap without being joined are counted once each.
 */
export function volumeOf(solid: Solid): number {
  const p = solid.positions;
  let six = 0;
  for (let i = 0; i < p.length; i += 9) {
    six +=
      p[i]! * (p[i + 4]! * p[i + 8]! - p[i + 5]! * p[i + 7]!) -
      p[i + 1]! * (p[i + 3]! * p[i + 8]! - p[i + 5]! * p[i + 6]!) +
      p[i + 2]! * (p[i + 3]! * p[i + 7]! - p[i + 4]! * p[i + 6]!);
  }
  return six / 6;
}

/** A solid with its outside facing out, whichever way round its triangles were made. */
export function outward(solid: Solid): Solid {
  return volumeOf(solid) < 0 ? flip(solid) : solid;
}

/** Drops triangles with no area, which come from points that coincide and upset the cutting code. */
export function withoutSlivers(solid: Solid): Solid {
  const keep: number[] = [];
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  for (let i = 0; i < solid.positions.length; i += 9) {
    a.fromArray(solid.positions, i);
    b.fromArray(solid.positions, i + 3).sub(a);
    c.fromArray(solid.positions, i + 6).sub(a);
    if (b.cross(c).lengthSq() > 1e-18) keep.push(i);
  }
  if (keep.length * 9 === solid.positions.length) return solid;
  const positions = new Float32Array(keep.length * 9);
  const colors = new Float32Array(keep.length * 9);
  keep.forEach((from, index) => {
    positions.set(solid.positions.subarray(from, from + 9), index * 9);
    colors.set(solid.colors.subarray(from, from + 9), index * 9);
  });
  return { positions, colors };
}

/**
 * How many edges are not shared by exactly two triangles running opposite ways. Zero means
 * every part of the surface is closed, like a real object; more means holes or stray faces.
 */
export function openEdges(solid: Solid): number {
  const ids = new Map<string, number>();
  const corner = (i: number): number => {
    const key = `${Math.round(solid.positions[i]! * 1e4)},${Math.round(solid.positions[i + 1]! * 1e4)},${Math.round(solid.positions[i + 2]! * 1e4)}`;
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    return id;
  };
  // For each edge, the number of times it is walked one way minus the other. A closed surface walks every edge once each way.
  const balance = new Map<string, number>();
  for (let i = 0; i < solid.positions.length; i += 9) {
    const corners = [corner(i), corner(i + 3), corner(i + 6)];
    for (let k = 0; k < 3; k++) {
      const from = corners[k]!;
      const to = corners[(k + 1) % 3]!;
      if (from === to) continue;
      const key = from < to ? `${from}-${to}` : `${to}-${from}`;
      balance.set(key, (balance.get(key) ?? 0) + (from < to ? 1 : -1));
    }
  }
  let open = 0;
  for (const count of balance.values()) if (count !== 0) open++;
  return open;
}
