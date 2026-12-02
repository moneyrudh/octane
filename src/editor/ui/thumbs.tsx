// Small pictures of the shapes, for the Add shelf, the scene list and the inspector. Each is
// a low-poly solid drawn as flat-shaded SVG from a fixed three-quarter view, in the object's
// own color, so a row in the list looks like the thing it stands for.

import type { PrimitiveShape } from "../../engine/scene/doc";

type Point = readonly [number, number, number];

interface Solid {
  readonly corners: readonly Point[];
  /** Each face lists its corners, and names a point inside the solid so it can tell its outside from its inside. */
  readonly faces: readonly { readonly corners: readonly number[]; readonly inside: Point }[];
}

/** A face as drawn: where its corners land in the picture, and how much it faces the light, from 0 to 1. */
interface DrawnFace {
  readonly points: string;
  readonly lit: number;
}

interface Drawing {
  readonly viewBox: string;
  /** The faces that point at the viewer, furthest first. */
  readonly faces: readonly DrawnFace[];
}

// ---------------------------------------------------------------------------
// The shapes, as unit solids: -0.5 to 0.5 wide and deep, 0 to 1 tall
// ---------------------------------------------------------------------------

const range = (count: number): number[] => Array.from({ length: count }, (_, index) => index);

const ring = (count: number, radius: number, y: number): Point[] =>
  range(count).map((index) => {
    const angle = Math.PI / count + (index * 2 * Math.PI) / count;
    return [radius * Math.cos(angle), y, radius * Math.sin(angle)];
  });

const solid = (corners: Point[], faces: number[][], inside: Point): Solid => ({ corners, faces: faces.map((face) => ({ corners: face, inside })) });

const prism = (sides: number, radius: number): Solid =>
  solid(
    [...ring(sides, radius, 0), ...ring(sides, radius, 1)],
    [range(sides), range(sides).map((index) => index + sides), ...range(sides).map((index) => [index, (index + 1) % sides, ((index + 1) % sides) + sides, index + sides])],
    [0, 0.5, 0],
  );

const pyramid = (sides: number, radius: number): Solid =>
  solid([...ring(sides, radius, 0), [0, 1, 0]], [range(sides), ...range(sides).map((index) => [index, (index + 1) % sides, sides])], [0, 0.3, 0]);

function icosahedron(): Solid {
  const golden = (1 + Math.sqrt(5)) / 2;
  const fit = 0.5 / Math.hypot(1, golden);
  const corners: Point[] = [
    [-1, golden, 0],
    [1, golden, 0],
    [-1, -golden, 0],
    [1, -golden, 0],
    [0, -1, golden],
    [0, 1, golden],
    [0, -1, -golden],
    [0, 1, -golden],
    [golden, 0, -1],
    [golden, 0, 1],
    [-golden, 0, -1],
    [-golden, 0, 1],
  ];
  const faces = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];
  return solid(
    corners.map(([x, y, z]) => [x * fit, y * fit + 0.5, z * fit]),
    faces,
    [0, 0.5, 0],
  );
}

function ringSolid(): Solid {
  const around = 12;
  const across = 6;
  const radius = 0.34;
  const tube = 0.16;
  const corners: Point[] = [];
  const faces: Solid["faces"][number][] = [];
  for (const i of range(around)) {
    for (const j of range(across)) {
      const a = (i * 2 * Math.PI) / around;
      const b = (j * 2 * Math.PI) / across;
      const reach = radius + tube * Math.cos(b);
      corners.push([reach * Math.cos(a), 0.5 + 0.5 * Math.sin(b), reach * Math.sin(a)]);
    }
  }
  for (const i of range(around)) {
    for (const j of range(across)) {
      const nextI = (i + 1) % around;
      const nextJ = (j + 1) % across;
      const a = ((i + 0.5) * 2 * Math.PI) / around;
      faces.push({ corners: [i * across + j, nextI * across + j, nextI * across + nextJ, i * across + nextJ], inside: [radius * Math.cos(a), 0.5, radius * Math.sin(a)] });
    }
  }
  return { corners, faces };
}

/** Each shape's solid, and how wide, tall and deep to draw it so that it reads well when small. */
const SHAPES: Record<PrimitiveShape, { readonly solid: Solid; readonly size: Point }> = {
  box: { solid: prism(4, Math.SQRT1_2), size: [1.5, 1.5, 1.5] },
  sphere: { solid: icosahedron(), size: [1.5, 1.5, 1.5] },
  cylinder: { solid: prism(8, 0.5), size: [1.2, 1.8, 1.2] },
  cone: { solid: pyramid(8, 0.5), size: [1.5, 2, 1.5] },
  torus: { solid: ringSolid(), size: [2, 0.7, 2] },
  plane: { solid: prism(4, Math.SQRT1_2), size: [3, 0.2, 3] },
};

// ---------------------------------------------------------------------------
// Drawing: a fixed three-quarter view, lit from the upper right
// ---------------------------------------------------------------------------

const LIGHT = unit([0.6, 1, -0.3]);

function unit([x, y, z]: Point): Point {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
}

const subtract = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function draw(shape: PrimitiveShape): Drawing {
  const { solid: source, size } = SHAPES[shape];
  const [width, height, depth] = size;
  const place = ([x, y, z]: Point): Point => [x * width, y * height, z * depth];
  const corners = source.corners.map(place);

  const seen: { depth: number; flat: (readonly [number, number])[]; lit: number }[] = [];
  for (const face of source.faces) {
    const around = face.corners.map((index) => corners[index]!);
    const centre = around.reduce<Point>((sum, corner) => [sum[0] + corner[0] / around.length, sum[1] + corner[1] / around.length, sum[2] + corner[2] / around.length], [0, 0, 0]);
    let normal = cross(subtract(around[1]!, around[0]!), subtract(around[2]!, around[0]!));
    if (dot(normal, subtract(centre, place(face.inside))) < 0) normal = [-normal[0], -normal[1], -normal[2]];
    // The viewer looks along (-1, -1, -1), so a face is in view when its outside leans the other way.
    if (normal[0] + normal[1] + normal[2] <= 1e-9) continue;
    seen.push({
      depth: centre[0] + centre[1] + centre[2],
      flat: around.map(([x, y, z]) => [(x - z) * 0.866, (x + z) * 0.5 - y] as const),
      lit: Math.max(0, dot(unit(normal), LIGHT)),
    });
  }
  seen.sort((a, b) => a.depth - b.depth);

  const xs = seen.flatMap((face) => face.flat.map((point) => point[0]));
  const ys = seen.flatMap((face) => face.flat.map((point) => point[1]));
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const spanX = Math.max(...xs) - left;
  const spanY = Math.max(...ys) - top;
  const pad = Math.max(spanX, spanY) * 0.06;
  return {
    viewBox: [left - pad, top - pad, spanX + pad * 2, spanY + pad * 2].map((value) => value.toFixed(3)).join(" "),
    faces: seen.map((face) => ({ points: face.flat.map(([x, y]) => `${x.toFixed(3)},${y.toFixed(3)}`).join(" "), lit: face.lit })),
  };
}

const drawings = new Map<PrimitiveShape, Drawing>();

/** The picture of a shape. The geometry is worked out once; only the colors differ between uses. */
function drawingOf(shape: PrimitiveShape): Drawing {
  let drawing = drawings.get(shape);
  if (!drawing) {
    drawing = draw(shape);
    drawings.set(shape, drawing);
  }
  return drawing;
}

/** The grey that metal takes on from the world around it. */
const STEEL = [184, 192, 208] as const;

/**
 * The color of a face. A rough surface is lit evenly, a smooth one catches a highlight, and
 * metal greys and darkens. Something that glows is bright all over.
 */
function tone(color: string, lit: number, roughness: number, metalness: number, glow: boolean): string {
  const channels = [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16));
  const mixed = glow ? channels : channels.map((channel, index) => channel * (1 - 0.4 * metalness) + STEEL[index]! * 0.4 * metalness);
  const gain = glow ? 1 + 0.12 * lit : 0.58 + 0.14 * roughness - 0.13 * metalness + (0.66 - 0.3 * roughness + 0.06 * metalness) * lit;
  const shaded = mixed.map((channel) => Math.round(gain <= 1 ? channel * gain : channel + (255 - channel) * Math.min(1, (gain - 1) * 1.6)));
  return `rgb(${shaded.join(",")})`;
}

export function Thumb({
  shape,
  color,
  roughness = 0.5,
  metalness = 0,
  glow = false,
  width = 32,
  height = 28,
}: {
  shape: PrimitiveShape;
  /** As "#rrggbb". */
  color: string;
  roughness?: number;
  metalness?: number;
  /** Draw it as something that gives off light, not something lit. */
  glow?: boolean;
  width?: number;
  height?: number;
}) {
  const drawing = drawingOf(shape);
  return (
    <svg width={width} height={height} viewBox={drawing.viewBox} aria-hidden="true" className="shrink-0">
      {drawing.faces.map((face, index) => {
        const fill = tone(color, face.lit, roughness, metalness, glow);
        return <polygon key={index} points={face.points} fill={fill} stroke={fill} strokeWidth="0.02" strokeLinejoin="round" />;
      })}
    </svg>
  );
}
