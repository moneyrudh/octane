import { describe, expect, test } from "vitest";
import { Matrix4 } from "three";
import { buildProgram, MAX_TRIANGLES, ModelError } from "./build";
import { makeBuilder } from "./builder";
import { combine } from "./csg";
import { MODEL_API } from "./program";
import { runInNode } from "./sandbox.node";
import { box, cylinder, extrude, hull, lathe, sphere, tube } from "./shapes";
import { boundsOf, openEdges, paint, transform, triangleCount, volumeOf } from "./solid";

const build = makeBuilder(runInNode);
const fails = (code: string) => build(code).then(
  () => "it built",
  (error: unknown) => (error instanceof ModelError ? error.message : `not a ModelError: ${String(error)}`),
);

describe("shapes", () => {
  const shapes = {
    box: box(1, 2, 3),
    sphere: sphere(1),
    cylinder: cylinder(1, 2),
    cone: cylinder(1, 2, 8, 0),
    "extrusion with a hole": extrude([[0, 0], [2, 0], [2, 1], [1, 2], [0, 1]], 1, [[[0.5, 0.3], [1.5, 0.3], [1, 0.8]]]),
    cup: lathe([[0, 0], [1, 0], [1, 2], [0.8, 2], [0.8, 0.2], [0, 0.2]]),
    ring: lathe([[2, 0], [2.5, 0.5], [2, 1], [1.5, 0.5], [2, 0]]),
    "tapering tube": tube([[0, 0, 0], [0, 1, 0], [1, 2, 0], [2, 2, 1]], [0.3, 0.3, 0.2, 0], 6),
    hull: hull([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 1], [0.2, 0.2, 0.2]]),
  };

  test.each(Object.entries(shapes))("a %s is a closed surface with its outside facing out", (_name, solid) => {
    expect(openEdges(solid)).toBe(0);
    expect(volumeOf(solid)).toBeGreaterThan(0);
  });

  test("sizes are what was asked for", () => {
    expect(boundsOf(box(1, 2, 3))).toEqual({ min: [-0.5, -1, -1.5], max: [0.5, 1, 1.5] });
    expect(volumeOf(box(1, 2, 3))).toBeCloseTo(6);
    expect(boundsOf(cylinder(1, 2))).toEqual({ min: [-1, -1, -1], max: [1, 1, 1] });
    // The outline with the hole taken out: 3 - 0.25, one unit thick.
    expect(volumeOf(shapes["extrusion with a hole"])).toBeCloseTo(2.75);
  });

  test("an outline may be drawn either way round, and a profile from the top or the bottom", () => {
    const square = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;
    expect(volumeOf(extrude([...square].reverse(), 2))).toBeCloseTo(2);
    expect(volumeOf(lathe([[1, 2], [1, 0]]))).toBeCloseTo(volumeOf(lathe([[1, 0], [1, 2]])));
  });

  test("a mirror image is still the right way out", () => {
    const mirrored = transform(shapes.cup, new Matrix4().makeScale(-1, 1, 1));
    expect(volumeOf(mirrored)).toBeCloseTo(volumeOf(shapes.cup));
  });

  test("shapes that cannot be made say why", () => {
    expect(() => extrude([[0, 0], [1, 1], [2, 2]], 1)).toThrow("on one line");
    expect(() => lathe([[-1, 0], [1, 1]])).toThrow("other side of the axis");
    expect(() => hull([[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]])).toThrow("one plane");
  });
});

describe("joining and cutting", () => {
  const red = paint(box(2, 2, 2), "#ff0000");
  const ball = transform(paint(sphere(1.2), "#00ff00"), new Matrix4().makeTranslation(0.8, 0.8, 0));

  test("the three cuts split the material between them", () => {
    const joined = volumeOf(combine(red, ball, "union"));
    const shared = volumeOf(combine(red, ball, "intersect"));
    expect(volumeOf(combine(red, ball, "subtract"))).toBeCloseTo(volumeOf(red) - shared, 2);
    expect(joined).toBeCloseTo(volumeOf(red) + volumeOf(ball) - shared, 2);
  });

  test("each part keeps the color of the shape it came from", () => {
    const { colors } = combine(red, ball, "subtract");
    const seen = new Set<string>();
    for (let i = 0; i < colors.length; i += 3) seen.add(`${colors[i]},${colors[i + 1]},${colors[i + 2]}`);
    expect([...seen].sort()).toEqual(["0,1,0", "1,0,0"]);
  });

  test("a hole through a box, and a cut that leaves nothing", () => {
    // A 16-sided hole of radius 0.5 through 2 units of box.
    expect(volumeOf(combine(box(2, 2, 2), cylinder(0.5, 3), "subtract"))).toBeCloseTo(8 - 2 * 8 * 0.25 * Math.sin(Math.PI / 8), 2);
    expect(triangleCount(combine(box(1, 1, 1), box(3, 3, 3), "subtract"))).toBe(0);
  });
});

describe("programs", () => {
  test("the example the agent is given builds", async () => {
    const example = MODEL_API.slice(MODEL_API.indexOf("Example, a mug:\n") + "Example, a mug:\n".length);
    const { stats } = await build(example);
    expect(stats.bounds.min[1]).toBe(0);
    expect(stats.bounds.max[1]).toBe(0.9);
    // The handle sticks out on +X only.
    expect(stats.bounds.max[0]).toBeGreaterThan(-stats.bounds.min[0] + 0.2);
  });

  test("a car from loops, lists and every way of giving arguments", async () => {
    const { solid, stats } = await build(`
      const body = hull(box(2, 0.4, 1).move(0, 0.5, 0), box(1, 0.4, 0.9).move([-0.1, 0.9, 0])).color("#d33333");
      const wheels = [];
      for (const x of [-0.7, 0.7]) wheels.push(cylinder(0.25, 0.2, { segments: 10 }).rotate(90, 0, 0).move(x, 0.25, 0.5).color("#222222"));
      const window = box(0.6, 0.25, 2).move(-0.1, 0.9, 0);
      return [subtract(body, window), wheels, wheels.map((wheel) => wheel.mirror("z"))];
    `);
    // A ten-sided wheel on its side does not quite reach the ground.
    expect(stats.bounds.min[1]).toBeCloseTo(0, 1);
    expect(stats.bounds.max[0] - stats.bounds.min[0]).toBeCloseTo(2);
    expect(stats.triangles).toBe(triangleCount(solid));
    expect(stats.triangles).toBeGreaterThan(100);
  });

  test("align stands a shape on the ground", async () => {
    const { stats } = await build(`return sphere(1).move(3, 7, -2).align({ y: "min", x: "center" });`);
    expect(stats.bounds.min).toEqual([-1, 0, -3]);
  });

  test("the same program builds the same model every time, random numbers included", async () => {
    const code = `const rocks = []; for (let i = 0; i < 5; i++) rocks.push(box(1, 1, 1).move(Math.random() * 10, 0, Math.random() * 10)); return group(rocks);`;
    const first = await build(code);
    const second = await build(code);
    expect(second.stats).toEqual(first.stats);
    expect(first.stats.bounds.max[0] - first.stats.bounds.min[0]).toBeGreaterThan(2);
  });

  test("a shape can be used again after a method made a new one from it", async () => {
    const { stats } = await build(`const post = box(1, 2, 1).align({ y: "min" }); return group(post, post.move(5, 0, 0));`);
    expect(stats.bounds).toEqual({ min: [-0.5, 0, -0.5], max: [5.5, 2, 0.5] });
  });

  test.each([
    ["a mistake in the code, with its line", `const a = box(1, 1, 1);\nreturn b;`, "ReferenceError: b is not defined (line 2 of the program)"],
    ["code that does not parse", `return box(1, 1, 1`, "SyntaxError"],
    ["nothing returned", `box(1, 1, 1);`, "must end by returning a shape"],
    ["a bad size", `return box(1, -2, 1);`, "box(width, height, depth): height: Too small"],
    ["a missing argument", `return box(1, 2);`, "box(width, height, depth)"],
    ["a number that is not one", `return box(1, 0 / 0, 1);`, "box(1, NaN, 1) was given NaN. Every number must be finite. (line 1 of the program)"],
    ["an unknown option", `return sphere(1, { detail: 3 });`, "sphere(radius, { segments }): options"],
    ["a color by name", `return box(1, 1, 1).color("red");`, 'shape.color("#rrggbb"): color'],
    ["a method that does not exist", `return box(1, 1, 1).translate(1, 0, 0);`, "translate is not a function"],
    ["an outline on one line", `return extrude([[0, 0], [1, 1], [2, 2]], 1);`, "extrude(points, depth, { holes }): the outline has no area"],
    ["radii that do not match the path", `return tube([[0, 0, 0], [0, 1, 0]], [0.1, 0.2, 0.3]);`, "one for each point"],
    ["everything cut away", `return subtract(box(1, 1, 1), box(2, 2, 2));`, "The model is empty"],
    ["a loop that never ends", `while (true) {}`, "ran for more than 2 seconds"],
    ["too many steps", `let s = box(1, 1, 1); for (let i = 0; i < 5000; i++) s = s.move(1, 0, 0); return s;`, "more than 3000 shapes and steps"],
    ["too many triangles", `const all = []; for (let i = 0; i < 12; i++) all.push(sphere(1, { segments: 48 }).move(i * 3, 0, 0)); return group(all);`, `the most allowed is ${MAX_TRIANGLES}`],
  ])("%s is reported so that it can be fixed", async (_name, code, message) => {
    expect(await fails(code)).toContain(message);
  });

  test("a program cannot reach Node", async () => {
    expect(await fails(`return process.exit(1);`)).toContain("process is not defined");
    expect(await fails(`return require("fs");`)).toContain("require is not defined");
  });

  test("a program that is too long is refused before it runs", async () => {
    expect(await fails(`return box(1, 1, 1); //${"x".repeat(20_000)}`)).toContain("the most allowed is 20000");
  });
});

describe("steps from the sandbox are not trusted", () => {
  test.each([
    ["text that is not JSON", "nonsense"],
    ["a shape that refers to a later step", JSON.stringify({ ops: [{ op: "group", args: [{ ref: 0 }] }], root: 0 })],
    ["a step that does not exist", JSON.stringify({ ops: [{ op: "constructor", args: [] }], root: 0 })],
    ["a root that is not a step", JSON.stringify({ ops: [{ op: "box", args: [1, 1, 1] }], root: 4 })],
  ])("%s is refused", (_name, steps) => {
    expect(() => buildProgram(steps)).toThrow(ModelError);
  });
});
