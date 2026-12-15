// Builds a model from the steps a program recorded. The steps arrive as text from the
// sandbox, so nothing about them is trusted: each is checked before it is carried out, and
// the work is capped, since a short program can ask for a great deal of geometry.

import { Matrix4, Vector3 } from "three";
import { z } from "zod";
import { ColorSchema } from "../scene/doc";
import { toQuaternion } from "../scene/math";
import { combine, type Cut } from "./csg";
import { MAX_STEPS, type OpName } from "./program";
import { box, cylinder, extrude, hull, lathe, sphere, tube } from "./shapes";
import { boundsOf, merge, paint, transform, triangleCount, type Bounds, type Point, type Solid } from "./solid";

/** The most triangles a finished model may have. Low-poly models have a few hundred. */
export const MAX_TRIANGLES = 20_000;
/** The most triangles any one step may produce on the way. */
const MAX_STEP_TRIANGLES = 60_000;
/** How long building may take, in milliseconds. It runs on the page's own thread. */
const BUILD_LIMIT_MS = 4000;

/** A problem with a model program, worded for whoever wrote it. */
export class ModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelError";
  }
}

export interface ModelStats {
  readonly triangles: number;
  /** The box around the model, in its own space. */
  readonly bounds: Bounds;
}

export interface BuiltModel {
  readonly solid: Solid;
  readonly stats: ModelStats;
}

const Ref = z.strictObject({ ref: z.number().int().min(0) });
type Ref = z.infer<typeof Ref>;

const ProgramSchema = z.strictObject({
  ops: z.array(z.strictObject({ op: z.string(), args: z.array(z.unknown()) })).max(MAX_STEPS),
  root: z.number().int().min(0),
});

const size = z.number().positive().max(10_000);
const coordinate = z.number().min(-10_000).max(10_000);
const segments = z.number().int().min(3).max(64);
const point2 = z.tuple([coordinate, coordinate]);
const point3 = z.tuple([coordinate, coordinate, coordinate]);
const outline = z.array(point2).min(3).max(500);
const side = z.enum(["min", "center", "max"]);

interface Op {
  /** How the call is written, for error messages. */
  readonly usage: string;
  /** The name of each argument, in order. The last name also stands for any further arguments. */
  readonly names: readonly string[];
  readonly args: z.ZodType;
  readonly run: (args: never, get: (ref: Ref) => Solid) => Solid;
}

function op<Schema extends z.ZodType>(usage: string, names: readonly string[], args: Schema, run: (args: z.infer<Schema>, get: (ref: Ref) => Solid) => Solid): Op {
  return { usage, names, args, run };
}

const cut = (name: Cut): Op =>
  op(`${name}(a, b, ...)`, ["a", "b"], z.tuple([Ref, Ref], Ref), (refs, get) => refs.slice(1).reduce((result, ref) => combine(result, get(ref), name), get(refs[0])));

const moved = (solid: Solid, x: number, y: number, z: number) => transform(solid, new Matrix4().makeTranslation(x, y, z));

const OPS: Record<OpName, Op> = {
  box: op("box(width, height, depth)", ["width", "height", "depth"], z.tuple([size, size, size]), ([width, height, depth]) => box(width, height, depth)),
  sphere: op("sphere(radius, { segments })", ["radius", "options"], z.tuple([size, z.strictObject({ segments: segments.optional() }).optional()]), ([radius, options]) =>
    sphere(radius, options?.segments),
  ),
  cylinder: op(
    "cylinder(radius, height, { segments, topRadius })",
    ["radius", "height", "options"],
    z.tuple([size, size, z.strictObject({ segments: segments.optional(), topRadius: z.number().min(0).max(10_000).optional() }).optional()]),
    ([radius, height, options]) => cylinder(radius, height, options?.segments, options?.topRadius),
  ),
  cone: op("cone(radius, height, { segments })", ["radius", "height", "options"], z.tuple([size, size, z.strictObject({ segments: segments.optional() }).optional()]), ([radius, height, options]) =>
    cylinder(radius, height, options?.segments, 0),
  ),
  extrude: op(
    "extrude(points, depth, { holes })",
    ["points", "depth", "options"],
    z.tuple([outline, size, z.strictObject({ holes: z.array(outline).max(50).optional() }).optional()]),
    ([points, depth, options]) => extrude(points, depth, options?.holes),
  ),
  lathe: op("lathe(points, { segments })", ["points", "options"], z.tuple([z.array(point2).min(2).max(500), z.strictObject({ segments: segments.optional() }).optional()]), ([points, options]) =>
    lathe(points, options?.segments),
  ),
  tube: op(
    "tube(path, radius, { segments })",
    ["path", "radius", "options"],
    z.tuple([z.array(point3).min(2).max(500), z.union([size, z.array(z.number().min(0).max(10_000)).min(2).max(500)]), z.strictObject({ segments: segments.optional() }).optional()]),
    ([path, radius, options]) => {
      if (Array.isArray(radius) && radius.length !== path.length) throw new Error(`radius has ${radius.length} numbers and path has ${path.length} points; a list of radii needs one for each point`);
      return tube(path, Array.isArray(radius) ? radius : path.map(() => radius), options?.segments);
    },
  ),
  hull: op("hull(a, b, ...)", ["a"], z.tuple([z.union([Ref, point3, z.array(point3).max(2000)])], z.union([Ref, point3, z.array(point3).max(2000)])), (parts, get) => {
    const points: Point[] = [];
    let first: Solid | undefined;
    for (const part of parts) {
      if (Array.isArray(part)) {
        if (typeof part[0] === "number") points.push(part as Point);
        else points.push(...(part as Point[]));
        continue;
      }
      const solid = get(part);
      first ??= solid;
      for (let i = 0; i < solid.positions.length; i += 3) points.push([solid.positions[i]!, solid.positions[i + 1]!, solid.positions[i + 2]!]);
    }
    const wrapped = hull(points);
    // A hull is one new surface, so it takes one color: that of the first shape it was made from.
    return first && first.colors.length > 0 ? { positions: wrapped.positions, colors: wrapped.colors.map((_, i) => first.colors[i % 3]!) } : wrapped;
  }),
  group: op("group(a, b, ...)", ["a"], z.tuple([Ref], Ref), (refs, get) => merge(refs.map(get))),
  union: cut("union"),
  subtract: cut("subtract"),
  intersect: cut("intersect"),

  move: op("shape.move(x, y, z)", ["shape", "x", "y", "z"], z.tuple([Ref, coordinate, coordinate, coordinate]), ([ref, x, y, z], get) => moved(get(ref), x, y, z)),
  rotate: op("shape.rotate(x, y, z)", ["shape", "x", "y", "z"], z.tuple([Ref, coordinate, coordinate, coordinate]), ([ref, x, y, z], get) =>
    transform(get(ref), new Matrix4().makeRotationFromQuaternion(toQuaternion([x, y, z]))),
  ),
  scale: op("shape.scale(factor) or shape.scale(x, y, z)", ["shape", "x", "y", "z"], z.union([z.tuple([Ref, size]), z.tuple([Ref, size, size, size])]), ([ref, x, y = x, z = x], get) =>
    transform(get(ref), new Matrix4().makeScale(x, y, z)),
  ),
  mirror: op('shape.mirror("x")', ["shape", "axis"], z.tuple([Ref, z.enum(["x", "y", "z"])]), ([ref, axis], get) =>
    transform(get(ref), new Matrix4().makeScale(axis === "x" ? -1 : 1, axis === "y" ? -1 : 1, axis === "z" ? -1 : 1)),
  ),
  color: op('shape.color("#rrggbb")', ["shape", "color"], z.tuple([Ref, ColorSchema]), ([ref, color], get) => paint(get(ref), color)),
  align: op(
    'shape.align({ x, y, z }), each "min", "center" or "max"',
    ["shape", "sides"],
    z.tuple([Ref, z.strictObject({ x: side.optional(), y: side.optional(), z: side.optional() })]),
    ([ref, sides], get) => {
      const solid = get(ref);
      const bounds = boundsOf(solid);
      if (!bounds) return solid;
      const shift = ([sides.x, sides.y, sides.z] as const).map((where, axis) => {
        if (where === undefined) return 0;
        return -(where === "min" ? bounds.min[axis]! : where === "max" ? bounds.max[axis]! : (bounds.min[axis]! + bounds.max[axis]!) / 2);
      });
      return moved(solid, shift[0]!, shift[1]!, shift[2]!);
    },
  ),
};

/**
 * Carries out the steps of a program and returns the model they make.
 * @param program the JSON text a run of the program gave back
 * @throws ModelError if a step makes no sense or the model is too heavy
 */
export function buildProgram(program: string): BuiltModel {
  let parsed: z.infer<typeof ProgramSchema>;
  try {
    parsed = ProgramSchema.parse(JSON.parse(program));
  } catch {
    throw new ModelError("The program did not give back a list of steps that can be read.");
  }
  const { ops, root } = parsed;
  const started = performance.now();
  const made: Solid[] = [];

  ops.forEach((step, index) => {
    const known = Object.hasOwn(OPS, step.op) ? OPS[step.op as OpName] : undefined;
    if (!known) throw new ModelError(`There is no "${step.op}" to build with.`);
    const args = known.args.safeParse(step.args);
    if (!args.success) throw new ModelError(`${known.usage}: ${explain(args.error, known.names)}`);
    if (performance.now() - started > BUILD_LIMIT_MS) throw new ModelError("The model takes too long to build. Use fewer segments, and group parts instead of joining or cutting them where you can.");

    const get = (ref: Ref): Solid => {
      const solid = made[ref.ref];
      // A shape can only come from an earlier step, which also rules out a step that depends on itself.
      if (ref.ref >= index || !solid) throw new ModelError(`${known.usage}: one of its shapes does not exist.`);
      return solid;
    };
    let solid: Solid;
    try {
      solid = known.run(args.data as never, get);
    } catch (error) {
      if (error instanceof ModelError) throw error;
      throw new ModelError(`${known.usage}: ${error instanceof Error ? error.message : String(error)}.`);
    }
    if (triangleCount(solid) > MAX_STEP_TRIANGLES) throw new ModelError(`${known.usage} made ${triangleCount(solid)} triangles, which is far too many. Use fewer segments or simpler shapes.`);
    made.push(solid);
  });

  const solid = made[root];
  if (!solid) throw new ModelError("The program did not return one of its shapes.");
  const bounds = boundsOf(solid);
  if (!bounds) throw new ModelError("The model is empty: everything was cut away, or the shapes that were meant to overlap do not.");
  const triangles = triangleCount(solid);
  if (triangles > MAX_TRIANGLES) throw new ModelError(`The model has ${triangles} triangles, and the most allowed is ${MAX_TRIANGLES}. Use fewer segments, and group parts instead of joining them.`);
  if (bounds.max.some((value, axis) => value - bounds.min[axis]! > 10_000 || Math.abs(value) > 100_000)) throw new ModelError("The model is far too large or far from its origin.");
  return { solid, stats: { triangles, bounds: { min: rounded(bounds.min), max: rounded(bounds.max) } } };
}

/** What is wrong with the arguments of a call, in one line, naming each argument as the usage does. */
function explain(error: z.ZodError, names: readonly string[]): string {
  const lines = error.issues.slice(0, 3).map((issue) => {
    // A union of several forms fails with one issue that holds the issues of each form. The first form is the usual one.
    const inner = issue.code === "invalid_union" && issue.errors[0]?.[0] ? issue.errors[0][0] : issue;
    const path = [...issue.path, ...(inner === issue ? [] : inner.path)];
    const position = typeof path[0] === "number" ? path[0] : undefined;
    const name = position === undefined ? "the arguments" : (names[Math.min(position, names.length - 1)] ?? "an argument");
    const rest = path.slice(1).map((part) => (typeof part === "number" ? `[${part}]` : `.${String(part)}`)).join("");
    return `${name}${rest}: ${inner.message}`;
  });
  return lines.join("; ");
}

function rounded(point: Point): Point {
  const vector = new Vector3(...point);
  return [Math.round(vector.x * 1000) / 1000, Math.round(vector.y * 1000) / 1000, Math.round(vector.z * 1000) / 1000];
}
