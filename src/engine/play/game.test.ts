import { describe, expect, it } from "vitest";
import { STEP } from "./game";
import { inlineHost } from "./host.inline";
import { eulerFromQuat, lookAlong, quatFromEuler, rotate } from "./math";
import type { BodySetup, EntitySetup, GameSetup } from "./setup";

const body = (type: BodySetup["type"], half: [number, number, number], more: Partial<BodySetup> = {}): BodySetup => ({
  type,
  friction: 0.6,
  bounce: 0,
  sensor: false,
  lockRotation: false,
  colliders: [{ shape: "box", half, position: [0, 0, 0], rotation: [0, 0, 0, 1] }],
  ...more,
});
const thing = (id: string, more: Partial<EntitySetup> = {}): EntitySetup => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  parent: null,
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  visible: true,
  scripts: [],
  ...more,
});
const floor = thing("floor", { body: body("static", [20, 0, 20]) });
const player = (code: string, more: Partial<EntitySetup> = {}) => thing("player", { position: [0, 0.5, 0], body: body("dynamic", [0.5, 0.5, 0.5], { lockRotation: true }), scripts: [{ asset: "main", props: {} }], ...more });
const game = (entities: EntitySetup[], scripts: Record<string, string> = {}): GameSetup => ({
  gravity: 9.81,
  entities,
  scripts: Object.fromEntries(Object.entries(scripts).map(([id, code]) => [id, { name: `${id}.js`, code }])),
});
const where = (report: Awaited<ReturnType<Awaited<ReturnType<typeof inlineHost>>["run"]>>, id: string) => report.objects.find((object) => object.id === id)!;

describe("physics", () => {
  it("drops a dynamic body onto a static one, and leaves it resting there", async () => {
    const link = await inlineHost(game([floor, thing("crate", { position: [0, 3, 0], body: body("dynamic", [0.5, 0.5, 0.5]) })]));
    const report = await link.run(3, []);
    expect(where(report, "crate").position[1]).toBeCloseTo(0.5, 1);
    expect(where(report, "crate").moved).toBe(true);
    expect(where(report, "floor").moved).toBe(false);
    expect(report).toMatchObject({ seconds: 3, state: "running", problems: [] });
  });

  it("lets a sensor be passed through, and a bouncy body bounce", async () => {
    const gate = thing("gate", { position: [0, 2, 0], body: body("static", [2, 0.1, 2], { sensor: true }) });
    const ball = thing("ball", { position: [0, 4, 0], body: { ...body("dynamic", [0, 0, 0], { bounce: 0.9 }), colliders: [{ shape: "ball", radius: 0.5, position: [0, 0, 0] }] } });
    const link = await inlineHost(game([{ ...floor, body: body("static", [20, 0, 20], { bounce: 0.9 }) }, gate, ball]));
    // After 0.95 s it has fallen through the gate, hit the floor and is on its way back up.
    const report = await link.run(1.2, []);
    expect(where(report, "ball").position[1]).toBeGreaterThan(0.8);
  });

  it("moves an object without a body by its own speed and spin", async () => {
    const link = await inlineHost(game([thing("cloud", { scripts: [{ asset: "main", props: {} }] })], { main: "self.velocity = [2, 0, 0]; self.spin.y = 90;" }));
    const frame = (await link.run(1, [])).frame;
    expect(frame.transforms[0]).toBeCloseTo(2, 3);
    expect(eulerFromQuat([frame.transforms[3]!, frame.transforms[4]!, frame.transforms[5]!, frame.transforms[6]!])[1]).toBeCloseTo(90, 1);
  });
});

describe("scripts", () => {
  it("drive a body from the keys, and jump only from the ground", async () => {
    const code = `
      let jumps = 0;
      function update(dt) {
        self.velocity.x = input.x * props.speed;
        if (input.pressed("space") && self.grounded) { self.velocity.y = 6; jumps++; game.hud("Jumps", jumps); }
      }`;
    const link = await inlineHost(game([floor, player(code, { scripts: [{ asset: "main", props: { speed: 4 } }] })], { main: code }));
    const report = await link.run(2, [
      { at: 0.2, key: "d", hold: 1 },
      { at: 0.3, key: "space" },
      // In the air: this one must not count.
      { at: 0.6, key: "space" },
    ]);
    expect(where(report, "player").position[0]).toBeCloseTo(4, 0);
    expect(where(report, "player").position[1]).toBeCloseTo(0.5, 1);
    expect(report.hud.lines).toEqual([["Jumps", "1"]]);
    expect(report.problems).toEqual([]);
  });

  it("hear about collisions, keep score, destroy things and win", async () => {
    const coin = (id: string, x: number) => thing(id, { name: id === "coin" ? "Coin" : `Coin ${id.slice(4)}`, position: [x, 0.5, 0], body: body("static", [0.2, 0.2, 0.2], { sensor: true }), scripts: [{ asset: "coin", props: {} }] });
    const scripts = {
      main: `let score = 0; function update() { self.velocity.x = 3; } function message(name, amount) { if (name === "score") { score += amount; game.hud("Score", score); if (game.findAll("Coin").length === 0) game.win("All coins!"); } }`,
      coin: `function collide(other) { if (other.name === "Player") { self.destroy(); other.send("score", 1); } }`,
    };
    const link = await inlineHost(game([floor, player(scripts.main), coin("coin", 2), coin("coin2", 4)], scripts));
    const report = await link.run(5, []);
    expect(report).toMatchObject({ state: "won", destroyed: ["Coin", "Coin 2"], problems: [] });
    expect(report.hud).toEqual({ lines: [["Score", "2"]], message: "All coins!" });
    // The game stopped when it was won, well before the five seconds were up.
    expect(report.seconds).toBeLessThan(2);
    expect(report.frame.ids).toEqual(["floor", "player"]);
    expect(report.frame.events).toEqual([{ type: "destroy", id: "coin" }, { type: "destroy", id: "coin2" }]);
    // Nothing moves once the game is over.
    expect((await link.frame(1, [])).transforms[10]).toBeCloseTo(report.frame.transforms[10]!, 5);
  });

  it("clone a hidden object, which itself takes no part", async () => {
    const bullet = thing("bullet", { visible: false, position: [0, 5, 0], body: body("dynamic", [0.1, 0.1, 0.1]), scripts: [{ asset: "bullet", props: {} }], });
    const tip = thing("tip", { parent: "bullet", position: [0, 0, -0.2] });
    const scripts = {
      main: `const shot = game.find("Bullet").clone({ position: [1, 1, 0], velocity: [0, 0, -10] }); game.log("made", shot.name, shot.visible, shot.children.length);`,
      bullet: `game.log("bullet script on", self.id);`,
    };
    const link = await inlineHost(game([floor, bullet, tip, player(scripts.main)], scripts));
    const report = await link.run(0.5, []);
    expect(report.logs).toEqual(["bullet script on c1", "made Bullet true 1"]);
    expect(report.spawned).toEqual(["Bullet"]);
    expect(report.frame.events).toEqual([{ type: "spawn", ids: [["bullet", "c1"], ["tip", "c2"]] }, { type: "look", id: "c1", visible: true }]);
    // The hidden original neither fell nor ran its script; the copy flew off.
    expect(where(report, "bullet").position).toEqual([0, 5, 0]);
    expect(where(report, "c1").position[2]).toBeLessThan(-3);
    // What is inside the copy travels with it, however it tumbles.
    expect(Math.hypot(...where(report, "c2").position.map((value, axis) => value - where(report, "c1").position[axis]!))).toBeCloseTo(0.2, 1);
  });

  it("see the world: find, raycast, lookAt and distance", async () => {
    const wall = thing("wall", { position: [0, 1, -5], body: body("static", [3, 1, 0.5]) });
    const eye = thing("eye", { position: [0, 1, 4], scripts: [{ asset: "eye", props: {} }] });
    const code = `
      const hit = game.raycast(self.position, [0, 0, -1], 50);
      game.log(hit.thing.name, hit.distance, hit.point.z);
      game.log(game.raycast(self.position, [0, 1, 0]) === null, game.find("Nobody") === null);
      self.lookAt(game.find("Wall"));
      game.log(self.rotation.toString(), self.distanceTo(0, 1, 0));
      self.lookAt(4, 1, 4);
      game.log(self.rotation.y);`;
    const link = await inlineHost(game([floor, wall, eye], { eye: code }));
    expect((await link.run(0.1, [])).logs).toEqual(["Wall 8.5 -4.5", "true true", "[0, 0, 0] 4", "-90"]);
  });

  it("report a mistake once, with its script, object and line, and keep the rest of the game going", async () => {
    const scripts = {
      main: `let n = 0;\nfunction update() {\n  n++;\n  if (n > 2) missing.call();\n}\nfunction collide() { game.log("still listening"); }`,
      broken: `this is not javascript`,
      bad: `self.position.x = 0 / 0;`,
      mover: `function update() { self.velocity.x = 1; }`,
    };
    const entities = [
      floor,
      player(scripts.main, { position: [0, 2, 0] }),
      thing("a", { scripts: [{ asset: "broken", props: {} }, { asset: "mover", props: {} }] }),
      thing("b", { scripts: [{ asset: "bad", props: {} }] }),
    ];
    const report = await (await inlineHost(game(entities, scripts))).run(1.5, []);
    expect(report.problems).toEqual([
      { script: "broken.js", object: "A", where: "start", message: expect.stringContaining("SyntaxError") as string },
      { script: "bad.js", object: "B", where: "start", message: "expected three numbers, and got [NaN, 0, 0] (line 1)" },
      { script: "main.js", object: "Player", where: "update", message: "ReferenceError: missing is not defined (line 4)" },
    ]);
    // The second script on A still ran, and the player's other hook still fires.
    expect(where(report, "a").position[0]).toBeGreaterThan(1);
    expect(report.logs).toEqual(["still listening"]);
  });

  it("can keep turning an object by adding to an angle, past the point where angles double back", async () => {
    const scripts = { main: `function update(dt) { self.rotation.y += 120 * dt; game.hud("y", self.rotation.y); }` };
    const coin = thing("coin", { body: body("static", [0.2, 0.2, 0.2], { sensor: true }), scripts: [{ asset: "main", props: {} }] });
    const report = await (await inlineHost(game([coin, thing("sign", { scripts: [{ asset: "main", props: {} }] })], scripts))).run(2, []);
    expect(report.hud.lines).toEqual([["y", "240"]]);
    expect(report.problems).toEqual([]);
  });

  it("cannot reach Node, and are stopped from cloning without end", async () => {
    const scripts = { main: `game.log(typeof process, typeof require, typeof globalThis.fetch);`, flood: `function update() { for (let i = 0; i < 500; i++) self.clone(); }` };
    const report = await (await inlineHost(game([player(scripts.main), thing("seed", { scripts: [{ asset: "flood", props: {} }] })], scripts))).run(0.2, []);
    expect(report.logs).toEqual(["undefined undefined undefined"]);
    expect(report.problems.some((problem) => problem.message.includes("2000 objects"))).toBe(true);
  });
});

describe("frames", () => {
  it("take whole steps for the time that passed, and send the list of objects only when it changes", async () => {
    const link = await inlineHost(game([thing("cloud", { scripts: [{ asset: "main", props: {} }] })], { main: "self.velocity.x = 60;" }));
    const first = await link.frame(STEP * 2.5, []);
    expect(first.ids).toEqual(["cloud"]);
    expect(first.transforms[0]).toBeCloseTo(2, 4);
    // The half step left over is used by the next frame.
    const second = await link.frame(STEP * 0.5, []);
    expect(second.ids).toBeUndefined();
    expect(second.transforms[0]).toBeCloseTo(3, 4);
    // A very slow frame does not try to catch up all at once.
    expect((await link.frame(10, [])).transforms[0]).toBeCloseTo(7, 4);
  });
});

describe("rotations", () => {
  it("turn Euler angles into a rotation and back", () => {
    for (const angles of [[0, 0, 0], [30, 0, 0], [0, 90, 0], [10, 20, 30], [-45, 80, 175]] as const) {
      eulerFromQuat(quatFromEuler(angles)).forEach((value, axis) => expect(value).toBeCloseTo(angles[axis]!, 4));
    }
    // 90 degrees about Y takes forward (-Z) to -X.
    rotate([0, 0, -1], quatFromEuler([0, 90, 0])).forEach((value, axis) => expect(value).toBeCloseTo([-1, 0, 0][axis]!, 6));
    rotate([0, 0, -1], lookAlong([3, 3, 0])).forEach((value, axis) => expect(value).toBeCloseTo([Math.SQRT1_2, Math.SQRT1_2, 0][axis]!, 6));
  });
});
