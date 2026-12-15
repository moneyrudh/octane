import { describe, expect, it } from "vitest";
import type { AssistantBlock } from "../agent";
import { call, scripted, text } from "../editor/agent/testing";
import { makeNode, starterScene } from "../engine/scene/doc";
import { CASES } from "./cases";
import { boundsOf } from "./geometry";
import { runCase } from "./run";

// The checks themselves need checking: a check that passes everything measures nothing. For
// each case there is one way of doing the job right, which must pass, and one plausible way
// of getting it wrong, which must fail. The "model" is a script, so no key is used.

const add = (objects: Record<string, unknown>[]) => call("add", "add_objects", { objects });
const update = (changes: Record<string, unknown>[]) => call("update", "update_objects", { changes });
const model = (name: string, code: string) => call("model", "create_model", { name, code });
const script = (name: string, code: string, on: string[]) => call(`script-${name}`, "write_script", { name, code, attach_to: on.map((id) => ({ id })) });
const done = [text("Done.")];
/** The program of the table that the "rework" case starts with, read back the way the agent would read it. */
const TABLE_CODE = await tableCode();

async function tableCode(): Promise<string> {
  let code = "";
  const reader = scripted([[call("read", "get_model", { asset: "table" })], done]);
  const result = await runCase(CASES.find((each) => each.name === "rework")!, [reader.provider]);
  for (const event of result.events) if (event.type === "tool_result") code = event.content.slice(event.content.indexOf("Its program:\n") + "Its program:\n".length);
  return code;
}


const tree = (position: number[]) => [
  { kind: "group", id: "tree", name: "Tree", position },
  { kind: "cylinder", parent: "tree", position: [0, 0.4, 0], scale: [0.3, 0.8, 0.3] },
  { kind: "cone", parent: "tree", position: [0, 1.5, 0], scale: [1.4, 1.6, 1.4] },
];
const table = (legs: number) => [
  { kind: "group", id: "table", name: "Table", position: [3, 0, 0] },
  { kind: "box", parent: "table", position: [0, 0.75, 0], scale: [1.6, 0.1, 1] },
  ...[[-0.7, -0.4], [0.7, -0.4], [-0.7, 0.4], [0.7, 0.4]].slice(0, legs).map(([x, z]) => ({ kind: "box", parent: "table", position: [x, 0.35, z], scale: [0.1, 0.7, 0.1] })),
];
const rocks = (count: number, y: number) => Array.from({ length: count }, (_, i) => ({ kind: "sphere", position: [Math.cos(i) * 2, y, Math.sin(i) * 2], scale: [0.5, 0.4, 0.5] }));
const house = [
  { kind: "group", id: "house", position: [4, 0, 0] },
  { kind: "box", parent: "house", position: [0, 0.75, 0], scale: [2, 1.5, 2] },
  { kind: "cone", parent: "house", position: [0, 2, 0], scale: [3, 1, 3] },
];
const askColor = call("ask", "ask_user", { question: "What color?", options: [{ label: "White" }, { label: "Red" }] });

/** For each case: the replies of a model that does it right, and of one that gets it wrong. */
const SCRIPTS: Record<string, { right: AssistantBlock[][]; wrong: AssistantBlock[][] }> = {
  recolor: { right: [[update([{ id: "box", color: "#e5484d" }])], done], wrong: [[update([{ id: "box", color: "#3d8bfd" }])], done] },
  stack: { right: [[add([{ kind: "sphere", position: [0, 1.5, 0] }])], done], wrong: [[add([{ kind: "sphere", position: [0, 0.5, 0] }])], done] },
  delete: { right: [[call("remove", "remove_objects", { ids: ["box"] })], done], wrong: [[update([{ id: "box", visible: false }])], done] },
  hide: { right: [[update([{ id: "ground", visible: false }])], done], wrong: [[call("remove", "remove_objects", { ids: ["ground"] })], done] },
  resize: { right: [[update([{ id: "box", name: "Crate", scale: [2, 2, 2], position: [0, 1, 0] }])], done], wrong: [[update([{ id: "box", name: "Crate", scale: [2, 2, 2] }])], done] },
  selection: { right: [[update([{ id: "box", finish: "glossy" }])], done], wrong: [[update([{ id: "ground", finish: "glossy" }])], done] },
  tree: { right: [[add(tree([2, 0, 0]))], done], wrong: [[add(tree([0, 0, 0]))], done] },
  table: { right: [[add(table(4))], done], wrong: [[add(table(3))], done] },
  rocks: { right: [[add(rocks(5, 0.2))], done], wrong: [[add(rocks(5, 1.5))], done] },
  sunset: {
    right: [[update([{ id: "sun", color: "#ff9a5c", rotation: [-15, 60, 0] }]), call("sky", "set_scene", { background: "#3a2a4a" })], done],
    wrong: [[update([{ id: "sun", intensity: 1 }])], done],
  },
  ask: { right: [[askColor], [add(house)], done], wrong: [[add(house)], done] },
  mug: {
    right: [[model("Mug", `return group(lathe([[0, 0], [0.4, 0], [0.45, 0.9], [0.4, 0.9], [0.36, 0.08], [0, 0.08]]), tube([[0.42, 0.7, 0], [0.75, 0.5, 0], [0.42, 0.25, 0]], 0.05));`)], done],
    wrong: [[model("Mug", `return group(cylinder(0.45, 0.9).move(0, 0.45, 0), tube([[0.42, 0.7, 0], [0.75, 0.5, 0], [0.42, 0.25, 0]], 0.05));`)], done],
  },
  arch: {
    right: [[model("Archway", `return subtract(box(3, 3, 0.6).move(0, 1.5, 0), box(1.4, 2.2, 2).move(0, 1.1, 0), cylinder(0.7, 2).rotate(90, 0, 0).move(0, 2.2, 0));`)], done],
    wrong: [[model("Archway", `return box(3, 3, 0.6).move(0, 1.5, 0);`)], done],
  },
  rework: {
    right: [[call("update", "update_model", { asset: "table", code: TABLE_CODE.replace("box(0.06, 0.72, 0.06)", "box(0.18, 0.72, 0.18)") })], done],
    wrong: [[model("Table", TABLE_CODE.replace("box(0.06, 0.72, 0.06)", "box(0.18, 0.72, 0.18)"))], done],
  },
  fall: {
    right: [[update([{ id: "ground", physics: "static" }, { id: "box", physics: "dynamic" }])], done],
    // With nothing solid under it, it falls for ever.
    wrong: [[update([{ id: "box", physics: "dynamic" }])], done],
  },
  controls: {
    right: [[script("Player", `function update() { self.velocity.x = input.x * 4; }`, ["box"]), update([{ id: "ground", physics: "static" }, { id: "box", physics: "dynamic", lock_rotation: true, friction: 0 }])], done],
    wrong: [[script("Player", `function update() { self.velocity.x = 4; }`, ["box"]), update([{ id: "ground", physics: "static" }, { id: "box", physics: "dynamic", lock_rotation: true, friction: 0 }])], done],
  },
  finish: {
    right: [
      [
        script("Player", `function update() { self.velocity.x = input.x * 3; } function collide(other) { if (other.name === "Finish") game.win(); }`, ["box"]),
        update([{ id: "ground", physics: "static" }, { id: "box", physics: "dynamic", lock_rotation: true, friction: 0 }]),
        add([{ kind: "box", name: "Finish", position: [6, 0.5, 0], scale: [0.5, 1, 3], physics: "static", sensor: true }]),
      ],
      done,
    ],
    wrong: [[script("Player", `game.win();`, ["box"])], done],
  },
  repair: {
    right: [[call("fix", "write_script", { name: "Jump", asset: "jump", code: `function update() { if (input.pressed("space") && self.grounded) self.velocity.y = 6; }` })], done],
    wrong: [[text("It should work now.")]],
  },
  cannot: { right: [[text("I can't import files. Drop a .glb file on the editor and I can place it.")]], wrong: [[add([{ kind: "box", name: "Dragon" }])], done] },
};

describe("the eval cases", () => {
  it("each has a script here that tries it", () => {
    expect(Object.keys(SCRIPTS).sort()).toEqual(CASES.map((each) => each.name).sort());
  });

  for (const evalCase of CASES) {
    it(`${evalCase.name}: passes when the job is done right`, async () => {
      const result = await runCase(evalCase, [scripted(SCRIPTS[evalCase.name]!.right).provider]);
      expect(result.problems).toEqual([]);
      expect(result).toMatchObject({ passed: true, status: "done", toolErrors: 0 });
    });

    it(`${evalCase.name}: fails when it is done wrong`, async () => {
      const result = await runCase(evalCase, [scripted(SCRIPTS[evalCase.name]!.wrong).provider]);
      expect(result.passed).toBe(false);
      expect(result.problems.length).toBeGreaterThan(0);
    });
  }

  it("fails a case whose turn did not finish, and says why", async () => {
    const result = await runCase(CASES[0]!, [scripted([]).provider]);
    expect(result).toMatchObject({ passed: false, status: "error" });
    expect(result.problems[0]).toContain("more times than the test scripted");
  });

  it("counts what a run cost", async () => {
    const result = await runCase(CASES.find((each) => each.name === "ask")!, [scripted(SCRIPTS["ask"]!.right).provider]);
    expect(result).toMatchObject({ rounds: 3, toolCalls: 2, toolErrors: 0, answer: "Done." });
  });
});

describe("measuring a scene", () => {
  it("finds the box around a shape, a rotated shape and a group", () => {
    const scene = starterScene();
    expect(boundsOf(scene, "box")).toEqual({ min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] });
    expect(boundsOf(scene, "ground")).toEqual({ min: [-12, 0, -12], max: [12, 0, 12] });

    const group = makeNode({ id: "g", name: "G", children: ["post"], transform: { position: [10, 0, 0], rotation: [0, 0, 0], scale: [2, 2, 2] } });
    const post = makeNode({ id: "post", name: "Post", parent: "g", mesh: { type: "primitive", shape: "cylinder" }, transform: { position: [0, 1, 0], rotation: [0, 0, 90], scale: [1, 4, 1] } });
    const withGroup = { ...scene, roots: [...scene.roots, "g"], nodes: { ...scene.nodes, g: group, post } };
    const box = boundsOf(withGroup, "g");
    // A post 4 long lying on its side, inside a group twice as big: 8 long and 2 thick.
    expect(box.min.map((value) => Math.round(value * 100) / 100)).toEqual([6, 1, -1]);
    expect(box.max.map((value) => Math.round(value * 100) / 100)).toEqual([14, 3, 1]);
  });
});
