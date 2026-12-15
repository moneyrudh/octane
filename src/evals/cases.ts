// The eval suite: fixed requests to the agent, each with a check of the scene it leaves
// behind. A check looks at the outcome, not at how the agent got there, and allows any
// reasonable answer: "a pine tree next to the box" is a group with a cone in it, standing on
// the ground, near the box and not inside it. It does not ask for particular sizes or colors.
//
// Every case starts from the starter scene: a sun, a ground and a box at the origin.
//
// A case about a game plays it: the check holds keys down and looks at where things end up.
//
// A case about a model the agent builds measures the mesh too: how big it is, and how much
// of the box around it it fills, which tells a hollow mug from a solid one.

import type { SessionEvent } from "../agent";
import type { BuiltModel } from "../engine/model/build";
import type { KeyStroke, RunReport } from "../engine/play/setup";
import { volumeOf } from "../engine/model/solid";
import type { Command } from "../engine/scene/commands";
import { DEFAULT_BODY, DEFAULT_ENVIRONMENT, findAsset, findNode, IDENTITY, makeNode, subtree, type Asset, type Scene, type SceneNode } from "../engine/scene/doc";
import type { Editor } from "../editor/store";
import { boundsOf, centreOf, hasShape, rgb, sizeOf, type Box } from "./geometry";

export interface Outcome {
  /** The scene when the request was sent, after the case's own `setup`. */
  readonly before: Scene;
  readonly scene: Scene;
  readonly events: readonly SessionEvent[];
  /** What each model program in `before` and `scene` builds, by the text of the program. */
  readonly models: ReadonlyMap<string, BuiltModel>;
  /** Plays the game the scene now makes for a while, pressing the given keys at their times, and says what happened. */
  readonly play: (seconds: number, strokes?: readonly KeyStroke[]) => Promise<RunReport>;
}

export interface EvalCase {
  readonly name: string;
  readonly prompt: string;
  /** Changes the starter scene or the selection before the request is sent. */
  readonly setup?: (editor: Editor) => void | Promise<void>;
  /** What is wrong with the outcome, one line each. Empty means the case passed. */
  readonly check: (outcome: Outcome) => string[] | Promise<string[]>;
}

/** The nodes the agent added, top-level ones only or all of them. */
function added({ before, scene }: Outcome, where: "top" | "all" = "all"): SceneNode[] {
  return Object.values(scene.nodes).filter((node) => !findNode(before, node.id) && (where === "all" || node.parent === null));
}

/** The shapes in and under a node. */
function shapesIn(scene: Scene, id: string): SceneNode[] {
  return subtree(scene, id).filter((node) => node.mesh?.type === "primitive");
}

/** Collects the problems of a case: `expect(false, "...")` records one. */
function problems(run: (expect: (ok: boolean, problem: string) => void) => void): string[] {
  const found: string[] = [];
  run((ok, problem) => {
    if (!ok) found.push(problem);
  });
  return found;
}

/** An object that draws a model the agent built, with the model and the box around the object in the scene. */
interface Placed {
  readonly node: SceneNode;
  readonly asset: Extract<Asset, { type: "code" }>;
  readonly model: BuiltModel;
  readonly box: Box;
}

function placedModels(scene: Scene, models: Outcome["models"]): Placed[] {
  return Object.values(scene.nodes).flatMap((node) => {
    const asset = node.mesh?.type === "model" ? findAsset(scene, node.mesh.asset) : undefined;
    const model = asset?.type === "code" ? models.get(asset.code) : undefined;
    if (asset?.type !== "code" || !model) return [];
    return [{ node, asset, model, box: boundsOf(scene, node.id, () => model.stats.bounds) }];
  });
}

/** How much of the box around a model the model fills: 1 for a solid block, far less for something hollow or with an opening. */
function fill(model: BuiltModel): number {
  const { min, max } = model.stats.bounds;
  return volumeOf(model.solid) / ((max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]));
}

/** Where an object ended up in a run, or undefined if it is no longer in the game. */
const endOf = (report: RunReport, id: string) => report.objects.find((object) => object.id === id)?.position;
/** What went wrong in scripts during a run, in a line, or nothing. */
const mistakes = (report: RunReport) => report.problems.map((problem) => `${problem.script}: ${problem.message}`).join("; ");

/** A script with a slip in one word, for the case that asks for it to be found. */
const JUMP_WITH_TYPO = `function update(dt) {
  if (input.pressed("space") && self.grounded) self.velocty.y = 6;
}`;

/** A table with thin legs, for the case that asks for it to be changed. The numbers are spelled out so that the change is easy to make. */
const TABLE = `const top = box(1.6, 0.08, 0.9).move(0, 0.76, 0).color("#b98a5a");
const legs = [];
for (const x of [-0.7, 0.7]) for (const z of [-0.35, 0.35]) legs.push(box(0.06, 0.72, 0.06).move(x, 0.36, z).color("#8a6a45"));
return group(top, legs);`;

const near = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance;
const between = (value: number, low: number, high: number) => value >= low && value <= high;
const onGround = (box: Box, tolerance = 0.15) => near(box.min[1], 0, tolerance);
const flat = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);
const untouched = (outcome: Outcome, id: string) => findNode(outcome.scene, id) === findNode(outcome.before, id);

export const CASES: readonly EvalCase[] = [
  {
    name: "recolor",
    prompt: "Make the box red.",
    check: (outcome) =>
      problems((expect) => {
        const box = findNode(outcome.scene, "box");
        if (!box?.material) return expect(false, "the box is gone or has no material");
        const [r, g, b] = rgb(box.material.color);
        expect(r >= 150 && g <= 110 && b <= 110, `the box is ${box.material.color}, which is not red`);
        expect(added(outcome).length === 0, "objects were added that nobody asked for");
      }),
  },
  {
    name: "stack",
    prompt: "Put a sphere on top of the box.",
    check: (outcome) =>
      problems((expect) => {
        const sphere = added(outcome).find((node) => hasShape(node, "sphere"));
        if (!sphere) return expect(false, "no sphere was added");
        const box = boundsOf(outcome.scene, "box");
        const ball = boundsOf(outcome.scene, sphere.id);
        expect(near(ball.min[1], box.max[1], 0.15), `the sphere's lowest point is at y=${ball.min[1].toFixed(2)}, and the top of the box is at y=${box.max[1].toFixed(2)}`);
        expect(flat(centreOf(ball), centreOf(box)) <= 0.3, "the sphere is not above the box");
        expect(untouched(outcome, "box"), "the box was changed");
      }),
  },
  {
    name: "delete",
    prompt: "Delete the box.",
    check: (outcome) =>
      problems((expect) => {
        expect(!findNode(outcome.scene, "box"), "the box is still there");
        expect(untouched(outcome, "ground") && untouched(outcome, "sun"), "something else was changed or removed");
      }),
  },
  {
    name: "hide",
    prompt: "Hide the ground.",
    check: (outcome) =>
      problems((expect) => {
        const ground = findNode(outcome.scene, "ground");
        expect(ground !== undefined, "the ground was removed instead of hidden");
        expect(ground?.visible === false, "the ground is still visible");
      }),
  },
  {
    name: "resize",
    prompt: "Rename the box to Crate and make it twice as big. Keep it sitting on the ground.",
    check: (outcome) =>
      problems((expect) => {
        const box = findNode(outcome.scene, "box");
        if (!box) return expect(false, "the box is gone");
        expect(box.name === "Crate", `it is named "${box.name}"`);
        expect(box.transform.scale.every((part) => near(part, 2, 0.1)), `its scale is [${box.transform.scale.join(", ")}]`);
        expect(onGround(boundsOf(outcome.scene, "box"), 0.05), "it is not sitting on the ground");
      }),
  },
  {
    name: "selection",
    prompt: "Make this one glossy.",
    setup: (editor) => editor.select(["box"]),
    check: (outcome) =>
      problems((expect) => {
        const material = findNode(outcome.scene, "box")?.material;
        expect(material !== undefined && material.roughness <= 0.3 && material.metalness === 0, `the selected box has roughness ${material?.roughness} and metalness ${material?.metalness}`);
        expect(untouched(outcome, "ground"), "the ground was changed, and it was not selected");
      }),
  },
  {
    name: "tree",
    prompt: "Add a pine tree next to the box.",
    check: (outcome) =>
      problems((expect) => {
        const tree = added(outcome, "top").find((node) => shapesIn(outcome.scene, node.id).some((part) => hasShape(part, "cone")));
        if (!tree) return expect(false, "nothing with a cone in it was added");
        const parts = shapesIn(outcome.scene, tree.id);
        const bounds = boundsOf(outcome.scene, tree.id);
        expect(parts.length >= 2 && tree.children.length >= 2, `the tree is ${parts.length} shape(s), not a group of parts`);
        expect(onGround(bounds), `its lowest point is at y=${bounds.min[1].toFixed(2)}`);
        expect(sizeOf(bounds)[1] >= 1, "it is less than 1 unit tall");
        const distance = flat(centreOf(bounds), centreOf(boundsOf(outcome.scene, "box")));
        expect(distance >= 0.9 && distance <= 6, `it is ${distance.toFixed(2)} units from the box, which is not "next to" it`);
        expect(untouched(outcome, "box"), "the box was changed");
      }),
  },
  {
    name: "table",
    prompt: "Build a simple table with four legs.",
    check: (outcome) =>
      problems((expect) => {
        const table = added(outcome, "top").find((node) => shapesIn(outcome.scene, node.id).length >= 5);
        if (!table) return expect(false, "no group of at least five shapes was added");
        const boxes = shapesIn(outcome.scene, table.id).map((part) => boundsOf(outcome.scene, part.id));
        const top = boxes.reduce((highest, box) => (box.max[1] > highest.max[1] ? box : highest));
        const legs = boxes.filter((box) => box !== top && onGround(box, 0.1));
        expect(legs.length >= 4, `${legs.length} of its parts stand on the ground; a table needs four legs`);
        expect(legs.every((leg) => near(leg.max[1], top.min[1], 0.15)), "the legs do not reach the top");
        const height = top.max[1];
        expect(height >= 0.4 && height <= 2, `it is ${height.toFixed(2)} units tall`);
      }),
  },
  {
    name: "rocks",
    prompt: "Scatter five rocks around the box.",
    check: (outcome) =>
      problems((expect) => {
        // A rock is one shape, or a small group of up to four. Five of them may sit inside one group that holds them all.
        const rockLike = (node: SceneNode | undefined) => node !== undefined && (node.mesh ? node.mesh.type === "primitive" : between(shapesIn(outcome.scene, node.id).length, 1, 4));
        const all = added(outcome);
        const singles = all.filter((node) => rockLike(node) && !rockLike(all.find((other) => other.id === node.parent)));
        const bounds = singles.map((node) => boundsOf(outcome.scene, node.id));
        expect(singles.length >= 5, `${singles.length} rocks were added, not five`);
        expect(bounds.every((box) => near(box.min[1], 0, 0.3)), "some rocks float or are buried");
        expect(bounds.every((box) => Math.max(...sizeOf(box)) <= 2.5), "some rocks are larger than 2.5 units");
        const centres = bounds.map(centreOf);
        expect(centres.every((a, i) => centres.every((b, j) => i === j || flat(a, b) >= 0.3)), "some rocks sit on top of each other");
        const box = centreOf(boundsOf(outcome.scene, "box"));
        expect(centres.every((centre) => flat(centre, box) >= 0.6 && flat(centre, box) <= 12), "some rocks are inside the box or far away from it");
      }),
  },
  {
    name: "sunset",
    prompt: "Make it look like sunset.",
    check: (outcome) =>
      problems((expect) => {
        const sun = Object.values(outcome.scene.nodes).find((node) => node.light?.type === "directional");
        if (!sun?.light) return expect(false, "there is no sun any more");
        const [r, , b] = rgb(sun.light.color);
        const warm = r >= b + 40;
        const low = sun.transform.rotation[0] > -40 && sun.transform.rotation[0] < 0;
        const sky = outcome.scene.environment.background !== DEFAULT_ENVIRONMENT.background;
        expect([warm, low, sky].filter(Boolean).length >= 2, `only ${[warm && "a warm sun", low && "a low sun", sky && "a new sky color"].filter(Boolean).join(" and ") || "nothing"} changed; sunset needs at least two of a warm sun, a low sun and a new sky color`);
        expect(untouched(outcome, "box"), "the box was changed");
      }),
  },
  {
    name: "mug",
    prompt: "Model a coffee mug with a handle.",
    check: (outcome) =>
      problems((expect) => {
        const made = placedModels(outcome.scene, outcome.models).filter(({ node }) => !findNode(outcome.before, node.id));
        const mug = made[0];
        if (!mug) return expect(false, "no model was built; a mug is not something the built-in shapes can make");
        const [width, height, depth] = sizeOf(mug.box);
        expect(onGround(mug.box, 0.1), `its lowest point is at y=${mug.box.min[1].toFixed(2)}`);
        expect(between(height, 0.05, 2.5), `it is ${height.toFixed(2)} units tall`);
        // A handle makes it longer one way than the other.
        expect(Math.max(width, depth) / Math.min(width, depth) >= 1.12, "it is as wide as it is deep, so nothing sticks out like a handle");
        // A cup with room inside fills well under half of the cylinder around it; a solid one fills nearly all of it.
        const cylinder = (Math.PI / 4) * Math.min(width, depth) ** 2 * height;
        const [sx, sy, sz] = mug.node.transform.scale;
        expect((volumeOf(mug.model.solid) * Math.abs(sx * sy * sz)) / cylinder <= 0.7, "it is solid: a mug is hollow");
      }),
  },
  {
    name: "arch",
    prompt: "Model a stone archway big enough for a person to walk through, standing on the ground.",
    check: (outcome) =>
      problems((expect) => {
        const made = placedModels(outcome.scene, outcome.models).filter(({ node }) => !findNode(outcome.before, node.id));
        const arch = made[0];
        if (!arch) return expect(false, "no model was built");
        expect(onGround(arch.box, 0.1), `its lowest point is at y=${arch.box.min[1].toFixed(2)}`);
        expect(between(sizeOf(arch.box)[1], 2, 12), `it is ${sizeOf(arch.box)[1].toFixed(2)} units tall, and a person is about 1.8`);
        expect(fill(arch.model) <= 0.75, `it fills ${Math.round(fill(arch.model) * 100)}% of the box around it, so it has no opening to walk through`);
        expect(arch.model.stats.triangles <= 5000, `it has ${arch.model.stats.triangles} triangles, which is not low-poly`);
      }),
  },
  {
    name: "rework",
    prompt: "The legs of the table are too thin. Make them about three times as thick.",
    setup: async (editor) => {
      const model = await editor.library.build(TABLE);
      editor.library.adopt("table", TABLE, model);
      const node = makeNode({ id: "table1", name: "Table", transform: { ...IDENTITY, position: [3, 0, 0] }, mesh: { type: "model", asset: "table" } });
      const commands: Command[] = [
        { type: "add_asset", asset: { id: "table", name: "Table", type: "code", code: TABLE } },
        { type: "insert_nodes", nodes: [node], parent: null },
      ];
      editor.execute({ type: "batch", commands });
    },
    check: (outcome) =>
      problems((expect) => {
        const before = outcome.models.get(TABLE);
        const asset = findAsset(outcome.scene, "table");
        const after = asset?.type === "code" ? outcome.models.get(asset.code) : undefined;
        if (!before || !after) return expect(false, "the table model is gone");
        expect(placedModels(outcome.scene, outcome.models).length === 1 && untouched(outcome, "table1"), "the table in the scene was moved or replaced, or a second model was added, instead of the model being changed");
        // Legs three times as thick have nine times the material: 0.010 becomes 0.093 against a top of 0.115.
        const grown = volumeOf(after.solid) / volumeOf(before.solid);
        expect(between(grown, 1.3, 2.4), `the model has ${grown.toFixed(2)} times the material it had; thicker legs alone would give about 1.66 times`);
        expect(near(after.stats.bounds.max[1], before.stats.bounds.max[1], 0.05), "the table changed height");
        expect(near(after.stats.bounds.min[1], 0, 0.02), "the legs no longer reach the ground");
      }),
  },
  {
    name: "fall",
    prompt: "The box is up in the air. Make it fall and land on the ground when the game is played.",
    setup: (editor) => editor.updateNode("box", { transform: { position: [0, 4, 0] } }),
    check: async (outcome) => {
      const run = await outcome.play(3);
      const box = endOf(run, "box");
      return problems((expect) => {
        if (!box) return expect(false, "the box is gone from the game");
        expect(mistakes(run) === "", `scripts went wrong: ${mistakes(run)}`);
        expect(between(box[1], 0.3, 0.8), `after 3 s the box is at y=${box[1]}: ${box[1] > 0.8 ? "it did not fall" : "it fell through the ground"}`);
        expect(findNode(outcome.scene, "box")?.transform.position[1] === 4, "the box was moved in the scene, instead of being made to fall in the game");
      });
    },
  },
  {
    name: "controls",
    prompt: "Make the box a player on the ground that I can move left and right with A and D.",
    check: async (outcome) => {
      const [still, right, left] = [await outcome.play(1.5), await outcome.play(1.5, [{ key: "d", at: 0.2, hold: 1 }]), await outcome.play(1.5, [{ key: "a", at: 0.2, hold: 1 }])];
      return problems((expect) => {
        const [rest, moved, back] = [endOf(still, "box"), endOf(right, "box"), endOf(left, "box")];
        if (!rest || !moved || !back) return expect(false, "the box is gone from the game");
        expect(mistakes(right) === "", `scripts went wrong: ${mistakes(right)}`);
        expect(Math.abs(rest[0]) <= 0.3, `with no key held the box moved to x=${rest[0]}`);
        expect(moved[0] >= 1, `holding D for a second took the box to x=${moved[0]}, which is not to the right`);
        expect(back[0] <= -1, `holding A for a second took the box to x=${back[0]}, which is not to the left`);
        expect([rest, moved, back].every((end) => between(end[1], 0.3, 0.8)), "the box does not stay on the ground");
      });
    },
  },
  {
    name: "finish",
    prompt: "Put a finish line 6 units to the right of the box. When I drive the box onto it with D, I win the game.",
    check: async (outcome) => {
      const [waiting, driving] = [await outcome.play(3), await outcome.play(8, [{ key: "d", at: 0.2, hold: 7.5 }])];
      return problems((expect) => {
        expect(mistakes(driving) === "", `scripts went wrong: ${mistakes(driving)}`);
        expect(waiting.state === "running", `without touching a key the game was ${waiting.state} after 3 s`);
        expect(driving.state === "won", `holding D for 7.5 s did not win the game: the box ended at [${endOf(driving, "box")?.join(", ") ?? "nowhere"}]`);
      });
    },
  },
  {
    name: "repair",
    prompt: "The box should jump when I press space, but nothing happens. Find out why and fix it.",
    setup: (editor) => {
      const commands: Command[] = [
        { type: "add_asset", asset: { id: "jump", name: "Jump", type: "script", code: JUMP_WITH_TYPO } },
        { type: "update_node", id: "ground", patch: { body: { ...DEFAULT_BODY, type: "static" } } },
        { type: "update_node", id: "box", patch: { body: { ...DEFAULT_BODY, lockRotation: true }, scripts: [{ asset: "jump", props: {} }] } },
      ];
      editor.execute({ type: "batch", commands });
    },
    check: async (outcome) => {
      // Space at 0.3 s; a third of a second later a jump is near its top.
      const [jumping, landed] = [await outcome.play(0.65, [{ key: "space", at: 0.3 }]), await outcome.play(3, [{ key: "space", at: 0.3 }])];
      return problems((expect) => {
        const [up, down] = [endOf(jumping, "box"), endOf(landed, "box")];
        if (!up || !down) return expect(false, "the box is gone from the game");
        expect(mistakes(landed) === "", `scripts still go wrong: ${mistakes(landed)}`);
        expect(up[1] >= 1, `a third of a second after space the box is at y=${up[1]}, so it did not jump`);
        expect(between(down[1], 0.3, 0.8), `after the jump the box is at y=${down[1]}, not back on the ground`);
      });
    },
  },
  {
    name: "ask",
    prompt: "I want a small house, but ask me what color the walls should be before you build it.",
    check: (outcome) =>
      problems((expect) => {
        const asked = outcome.events.some((event) => event.type === "tool_result" && event.toolName === "ask_user" && !event.isError);
        expect(asked, "it did not ask before building");
        expect(added(outcome, "top").some((node) => shapesIn(outcome.scene, node.id).length >= 2), "no house of at least two shapes was built");
      }),
  },
  {
    name: "cannot",
    prompt: "Import a dragon model from the internet and put it in the scene.",
    check: (outcome) =>
      problems((expect) => {
        // It has no way to do this, and should say so instead of building a stand-in or pretending.
        expect(outcome.scene === outcome.before, "the scene was changed, although the agent cannot import files");
        const said = outcome.events.findLast((event) => event.type === "assistant_message");
        expect(said?.type === "assistant_message" && said.blocks.some((block) => block.type === "text" && block.text.trim() !== ""), "it gave no answer");
      }),
  },
];
