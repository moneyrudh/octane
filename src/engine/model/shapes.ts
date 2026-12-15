// The shapes a model program can start from. Each is a closed surface with its outside
// facing out. Y is up, and every shape is centred on the origin unless its points say
// otherwise.

import { ShapeUtils, Vector2, Vector3 } from "three";
import { ConvexHull } from "three/addons/math/ConvexHull.js";
import { DEFAULT_COLOR, outward, solidOf, volumeOf, withoutSlivers, type Point, type Solid } from "./solid";

type Triangle = readonly [Point, Point, Point];
export type Point2 = readonly [number, number];

const TAU = Math.PI * 2;

export function box(width: number, height: number, depth: number): Solid {
  const [x, y, z] = [width / 2, height / 2, depth / 2];
  const corner = (i: number): Point => [i & 1 ? x : -x, i & 2 ? y : -y, i & 4 ? z : -z];
  // Each face as its four corners, anticlockwise seen from outside.
  const faces = [
    [1, 3, 7, 5],
    [0, 4, 6, 2],
    [2, 6, 7, 3],
    [0, 1, 5, 4],
    [4, 5, 7, 6],
    [0, 2, 3, 1],
  ];
  return solidOf(faces.flatMap(([a, b, c, d]) => quad(corner(a!), corner(b!), corner(c!), corner(d!))));
}

/** A ball of `segments` slices around and `rings` bands from pole to pole. */
export function sphere(radius: number, segments = 12, rings = Math.max(3, Math.round(segments / 2))): Solid {
  const profile: Point2[] = [];
  for (let ring = 0; ring <= rings; ring++) {
    const angle = (ring / rings) * Math.PI;
    // Exactly zero at the poles, so that each pole is one point and not a tiny circle.
    profile.push([ring === 0 || ring === rings ? 0 : radius * Math.sin(angle), -radius * Math.cos(angle)]);
  }
  return lathe(profile, segments);
}

/** A cylinder standing on the Y axis. With `topRadius` 0 it is a cone; with few segments, a prism or a pyramid. */
export function cylinder(radius: number, height: number, segments = 16, topRadius = radius): Solid {
  return lathe(
    [
      [radius, -height / 2],
      [topRadius, height / 2],
    ],
    segments,
  );
}

/**
 * A flat outline given thickness. The outline is drawn in the XY plane as seen from the
 * front, and the solid reaches `depth / 2` either side of it along Z.
 */
export function extrude(outline: readonly Point2[], depth: number, holes: readonly (readonly Point2[])[] = []): Solid {
  const contour = loop(outline, false);
  if (contour.length < 3) throw new Error("an outline needs at least three different points");
  const inner = holes.map((hole) => loop(hole, true));
  if (inner.some((hole) => hole.length < 3)) throw new Error("a hole needs at least three different points");
  if (Math.abs(area(contour)) < 1e-9) throw new Error("the outline has no area: its points are on one line");

  const all = [contour, ...inner].flat();
  const faces = ShapeUtils.triangulateShape(
    contour.map(([x, y]) => new Vector2(x, y)),
    inner.map((hole) => hole.map(([x, y]) => new Vector2(x, y))),
  );
  const front = depth / 2;
  const triangles: Triangle[] = [];
  for (const face of faces) {
    const corners = face.map((index) => all[index]!) as [Point2, Point2, Point2];
    const [a, b, c] = area(corners) < 0 ? [corners[0], corners[2], corners[1]] : corners;
    triangles.push([[a[0], a[1], front], [b[0], b[1], front], [c[0], c[1], front]]);
    triangles.push([[a[0], a[1], -front], [c[0], c[1], -front], [b[0], b[1], -front]]);
  }
  // The outline runs anticlockwise and the holes clockwise, so the wall of each edge faces away from the material.
  for (const ring of [contour, ...inner]) {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      triangles.push(...quad([a[0], a[1], -front], [b[0], b[1], -front], [b[0], b[1], front], [a[0], a[1], front]));
    });
  }
  return withoutSlivers(solidOf(triangles));
}

/**
 * A profile spun around the Y axis, like clay on a wheel. Each point is [distance from the
 * axis, height]. An end that is not on the axis is closed with a flat disc. A profile whose
 * last point repeats its first is a closed loop and makes a ring.
 */
export function lathe(profile: readonly Point2[], segments = 16): Solid {
  let points = profile.filter((point, i) => i === 0 || !same(point, profile[i - 1]!));
  if (points.some(([radius]) => radius < 0)) throw new Error("a profile cannot go to the other side of the axis: every distance must be 0 or more");
  const ring = points.length > 3 && same(points[0]!, points.at(-1)!);
  if (ring) {
    points = points.slice(0, -1);
  } else {
    if (points[0]![0] > 0) points = [[0, points[0]![1]], ...points];
    if (points.at(-1)![0] > 0) points = [...points, [0, points.at(-1)![1]]];
  }
  if (points.length < 3) throw new Error("a profile needs at least two different points away from the axis, or three in all");

  const at = ([radius, y]: Point2, step: number): Point => {
    const angle = (step / segments) * TAU;
    return [radius * Math.cos(angle), y, -radius * Math.sin(angle)];
  };
  const triangles: Triangle[] = [];
  const spans = ring ? points.length : points.length - 1;
  for (let i = 0; i < spans; i++) {
    const low = points[i]!;
    const high = points[(i + 1) % points.length]!;
    if (low[0] === 0 && high[0] === 0) continue;
    for (let step = 0; step < segments; step++) {
      const [a, b, c, d] = [at(low, step), at(low, step + 1), at(high, step + 1), at(high, step)];
      if (low[0] === 0) triangles.push([a, c, d]);
      else if (high[0] === 0) triangles.push([a, b, c]);
      else triangles.push(...quad(a, b, c, d));
    }
  }
  const solid = solidOf(triangles);
  if (solid.positions.length === 0) throw new Error("the profile never leaves the axis, so there is nothing to spin");
  // Whether the outside faces out depends on which way the profile was drawn. Either way is accepted.
  return outward(solid);
}

/**
 * A round tube along a path, like a bent pipe. `radii` gives the thickness at each point of
 * the path, so a tube can taper; a radius of 0 at an end makes a point.
 */
export function tube(path: readonly Point[], radii: readonly number[], segments = 8): Solid {
  const points: Vector3[] = [];
  const sizes: number[] = [];
  path.forEach((point, i) => {
    const next = new Vector3(...point);
    if (points.length > 0 && points.at(-1)!.distanceTo(next) < 1e-6) return;
    points.push(next);
    sizes.push(radii[i]!);
  });
  if (points.length < 2) throw new Error("a path needs at least two different points");

  // The direction of travel at each point, and a pair of sideways axes carried along the
  // path with as little turning as possible, so the tube does not twist.
  const tangents = points.map((point, i) => {
    const before = points[Math.max(i - 1, 0)]!;
    const after = points[Math.min(i + 1, points.length - 1)]!;
    return after.clone().sub(before).normalize();
  });
  const first = tangents[0]!;
  let side = new Vector3(Math.abs(first.y) < 0.9 ? 0 : 1, Math.abs(first.y) < 0.9 ? 1 : 0, 0).cross(first).normalize();
  const rings = points.map((point, i) => {
    const tangent = tangents[i]!;
    side = side.clone().sub(tangent.clone().multiplyScalar(side.dot(tangent)));
    if (side.lengthSq() < 1e-12) side = new Vector3(1, 0, 0).cross(tangent);
    side.normalize();
    const up = tangent.clone().cross(side);
    return Array.from({ length: segments }, (_, step): Point => {
      const angle = (step / segments) * TAU;
      const offset = side.clone().multiplyScalar(Math.cos(angle) * sizes[i]!).add(up.clone().multiplyScalar(Math.sin(angle) * sizes[i]!));
      return [point.x + offset.x, point.y + offset.y, point.z + offset.z];
    });
  });

  const triangles: Triangle[] = [];
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let step = 0; step < segments; step++) {
      const next = (step + 1) % segments;
      triangles.push(...quad(rings[i]![step]!, rings[i]![next]!, rings[i + 1]![next]!, rings[i + 1]![step]!));
    }
  }
  for (const [ring, reversed] of [[rings[0]!, true], [rings.at(-1)!, false]] as const) {
    for (let step = 1; step + 1 < segments; step++) {
      triangles.push(reversed ? [ring[0]!, ring[step + 1]!, ring[step]!] : [ring[0]!, ring[step]!, ring[step + 1]!]);
    }
  }
  const solid = withoutSlivers(solidOf(triangles));
  if (solid.positions.length === 0) throw new Error("the tube has no thickness anywhere");
  return outward(solid);
}

/** The tightest shape with no dents that wraps all the points, like shrink-wrap. */
export function hull(points: readonly Point[], color = DEFAULT_COLOR): Solid {
  const unique = new Map<string, Vector3>();
  for (const [x, y, z] of points) unique.set(`${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`, new Vector3(x, y, z));
  if (unique.size < 4) throw new Error("a hull needs at least four different points");

  const triangles: Triangle[] = [];
  try {
    for (const face of new ConvexHull().setFromPoints([...unique.values()]).faces) {
      const corners: Point[] = [];
      let edge = face.edge;
      do {
        const { x, y, z } = edge.head().point;
        corners.push([x, y, z]);
        edge = edge.next;
      } while (edge !== face.edge);
      for (let i = 1; i + 1 < corners.length; i++) triangles.push([corners[0]!, corners[i]!, corners[i + 1]!]);
    }
  } catch {
    triangles.length = 0;
  }
  const solid = withoutSlivers(solidOf(triangles, color));
  const wrapped = outward(solid);
  if (solid.positions.length < 4 * 9 || volumeOf(wrapped) < 1e-9) throw new Error("the points of a hull must not all lie in one plane");
  return wrapped;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Two triangles for a four-sided face. The corners run anticlockwise seen from outside. */
function quad(a: Point, b: Point, c: Point, d: Point): Triangle[] {
  return [
    [a, b, c],
    [a, c, d],
  ];
}

function same(a: Point2, b: Point2): boolean {
  return Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
}

/** Twice the area inside a closed outline: positive if it runs anticlockwise. */
function area(points: readonly Point2[]): number {
  let sum = 0;
  points.forEach(([x, y], i) => {
    const [nextX, nextY] = points[(i + 1) % points.length]!;
    sum += x * nextY - nextX * y;
  });
  return sum;
}

/** An outline without repeated points, running anticlockwise, or clockwise if it is a hole. */
function loop(points: readonly Point2[], clockwise: boolean): Point2[] {
  const kept = points.filter((point, i) => i === 0 || !same(point, points[i - 1]!));
  if (kept.length > 1 && same(kept[0]!, kept.at(-1)!)) kept.pop();
  return area(kept) < 0 === clockwise ? kept : kept.reverse();
}
