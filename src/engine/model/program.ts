// A model program: JavaScript, written by the agent, that describes a shape.
//
// The program never touches geometry. Each call it makes (`box`, `.move`, `subtract`) only
// writes down what was asked for and hands back a token for the result. What comes out of a
// run is that list of steps, as plain data, which the editor checks and then builds itself
// (see build.ts). So the code we did not write runs where it can reach nothing (see
// sandbox.ts), and has nothing to compute that could take long.

import type { Runner } from "./builder";

/** The longest program accepted, in characters. */
export { MAX_MODEL_CODE as MAX_CODE } from "../scene/doc";

/** The functions a program can call to make a shape. */
export const CREATORS = ["box", "sphere", "cylinder", "cone", "extrude", "lathe", "tube", "hull", "group", "union", "subtract", "intersect"] as const;
/** The methods of a shape. Each returns a new shape and leaves the old one as it was. */
export const METHODS = ["move", "rotate", "scale", "mirror", "color", "align"] as const;
export type OpName = (typeof CREATORS)[number] | (typeof METHODS)[number];

/** Take any number of shapes, given one by one or as a list. */
const MANY: readonly OpName[] = ["hull", "group", "union", "subtract", "intersect"];
/** Take x, y, z, given one by one or as a list. */
const TRIPLES: readonly OpName[] = ["move", "rotate", "scale"];

/** The most steps one program may record. */
export const MAX_STEPS = 3000;
/** How long a program may run, in milliseconds. It only records steps, so a real one takes a few. */
export const RUN_LIMIT_MS = 2000;

/** What a program is told when it runs too long: the same words wherever it ran. */
export const TOO_SLOW = `The program ran for more than ${RUN_LIMIT_MS / 1000} seconds and was stopped. Look for a loop that never ends.`;

/**
 * Runs inside the sandbox. `__run(code, limit)` runs a program and returns its steps as
 * JSON text: `{ ops: [{ op, args }], root }`, where a shape among the arguments is written
 * `{ ref: index of the step that made it }`. It throws an `Error` whose message is meant for
 * whoever wrote the program.
 *
 * This is text and not a function because it has to be handed to a worker in an empty page.
 */
export const STUB = `"use strict";
function __run(code, limit) {
  const CREATORS = ${JSON.stringify(CREATORS)};
  const METHODS = ${JSON.stringify(METHODS)};
  const MANY = ${JSON.stringify(MANY)};
  const TRIPLES = ${JSON.stringify(TRIPLES)};
  const ops = [];
  class Shape {
    constructor(index) { Object.defineProperty(this, "index", { value: index }); }
  }

  const show = (name, args) => {
    const shown = args.map((arg) => (arg instanceof Shape ? "shape" : typeof arg === "number" || arg === undefined ? String(arg) : typeof arg === "function" ? "function" : JSON.stringify(arg)));
    const text = name + "(" + shown.join(", ");
    return (text.length > 140 ? text.slice(0, 140) + "..." : text) + ")";
  };
  const encode = (value, where) => {
    if (value instanceof Shape) return { ref: value.index };
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error(where() + " was given " + value + ". Every number must be finite.");
      return value;
    }
    if (typeof value === "function") throw new Error(where() + " was given a function. Call it first and pass the result.");
    if (Array.isArray(value)) return value.map((item) => encode(item, where));
    if (value !== null && typeof value === "object") {
      const out = {};
      for (const key of Object.keys(value)) out[key] = encode(value[key], where);
      return out;
    }
    return value === undefined ? null : value;
  };
  const record = (name, args) => {
    if (ops.length >= limit) throw new Error("The program makes more than " + limit + " shapes and steps. Build the model from fewer parts.");
    while (args.length > 0 && args[args.length - 1] === undefined) args.pop();
    ops.push({ op: name, args: encode(args, () => show(name, args)) });
    return new Shape(ops.length - 1);
  };
  // A list of shapes may be given as it is: group(parts) is group(...parts). A list of points stays a list.
  const isPoints = (list) => typeof list[0] === "number" || (Array.isArray(list[0]) && typeof list[0][0] === "number");
  const spread = (args) => args.flatMap((arg) => (Array.isArray(arg) && !isPoints(arg) ? spread(arg) : [arg]));

  const api = {};
  for (const name of CREATORS) api[name] = (...args) => record(name, MANY.includes(name) ? spread(args) : args);
  for (const name of METHODS) {
    Shape.prototype[name] = function (...args) {
      return record(name, [this, ...(TRIPLES.includes(name) && args.length === 1 && Array.isArray(args[0]) ? args[0] : args)]);
    };
  }

  // The same program must build the same model every time it is opened, so chance is not left to chance.
  let seed = 0x9e3779b9;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  let made;
  try {
    made = new Function(...CREATORS, '"use strict";\\n' + code)(...CREATORS.map((name) => api[name]));
  } catch (error) {
    const message = error instanceof Error ? (error.name === "Error" ? "" : error.name + ": ") + error.message : String(error);
    // The engine wraps the program in three lines of its own.
    const at = /, <anonymous>:(\\d+):\\d+\\)/.exec(error instanceof Error && typeof error.stack === "string" ? error.stack : "");
    const line = at ? Number(at[1]) - 3 : 0;
    throw new Error(line >= 1 ? message + " (line " + line + " of the program)" : message);
  }
  if (Array.isArray(made)) made = api.group(made);
  if (!(made instanceof Shape)) {
    throw new Error("The program must end by returning a shape, such as \`return group(body, wheels);\`. It returned " + (made === undefined ? "nothing" : made === null ? "null" : "a " + typeof made) + ".");
  }
  return JSON.stringify({ ops, root: made.index });
}
`;

/** A runner for tests that need no sandbox at all: the steps are given, not computed. */
export const fixedRunner =
  (program: unknown): Runner =>
  () =>
    Promise.resolve(JSON.stringify(program));

/** What the agent is told about writing a program. It goes in the system prompt, so it must never vary. */
export const MODEL_API = `A program is the body of a JavaScript function. It builds shapes with the functions below and must end with \`return\` and one shape. Plain JavaScript only: variables, loops, functions and Math. Math.random() gives the same numbers on every run.

Y is up. Sizes are in units of about a metre. Every shape is centred on the origin unless its points say otherwise. Build the model standing on y = 0, centred on x = 0 and z = 0.

Making shapes:
- box(width, height, depth)
- sphere(radius, { segments })                 segments is 12 unless given
- cylinder(radius, height, { segments, topRadius })   stands on the Y axis; segments is 16; topRadius makes it taper
- cone(radius, height, { segments })           the point is up; 4 segments make a pyramid
- extrude(points, depth, { holes })            points is a flat outline [[x, y], ...] seen from the front; the shape reaches depth / 2 in front of and behind it along Z; holes is a list of outlines to leave out
- lathe(points, { segments })                  points is a profile [[distance from the Y axis, y], ...] that is spun around the Y axis, as on a potter's wheel; ends away from the axis are closed flat; repeat the first point at the end to make a ring
- tube(path, radius, { segments })             a round pipe along path [[x, y, z], ...]; radius is one number, or one per point for a taper (0 at an end makes a tip)
- hull(a, b, ...)                              the tightest shape with no dents around everything given: shapes, or points [x, y, z]. Good for rocks, hulls, wedges and rounded bodies

Every shape has these methods. Each returns a new shape; the one it was called on is unchanged and can be used again:
- .move(x, y, z)
- .rotate(x, y, z)                             degrees, about X, then Y, then Z, around the origin. Rotate before you move
- .scale(factor) or .scale(x, y, z)            from the origin
- .mirror("x")                                 the mirror image across the plane x = 0; also "y" and "z"
- .color("#rrggbb")                            colors every face of the shape
- .align({ x, y, z })                          each of x, y, z is "min", "center" or "max": moves the shape so that side of it is at 0. .align({ y: "min" }) stands it on the ground

Putting shapes together:
- group(a, b, ...)                             keeps the shapes as they are, as one. Cheap. Use it to assemble parts, even when they overlap
- union(a, b, ...)                             melts solid shapes into one
- subtract(a, b, ...)                          a with the others cut out of it. Make a cutter poke out past the surface it cuts, never end exactly on it
- intersect(a, b, ...)                         only what is inside all of them
A list works wherever several shapes do: group(parts). Cutting needs solid shapes; each part keeps its own color.

Example, a mug:
const cup = lathe([[0, 0], [0.4, 0], [0.45, 0.9], [0.4, 0.9], [0.36, 0.08], [0, 0.08]], { segments: 14 }).color("#e8e4da");
const handle = tube([[0.42, 0.7, 0], [0.7, 0.65, 0], [0.75, 0.4, 0], [0.42, 0.25, 0]], 0.05, { segments: 6 }).color("#e8e4da");
return group(cup, handle);`;
