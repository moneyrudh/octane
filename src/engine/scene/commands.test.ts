import { describe, expect, it } from "vitest";
import { CommandError, applyCommand, describeCommand, touchedNodes, type Command } from "./commands";
import { allNodes, makeNode, sceneProblems, starterScene, type Asset, type Scene } from "./doc";
import { tree } from "./testing";

const ROCK: Asset = { id: "rock", name: "rock.glb", type: "model", format: "glb", size: 1200 };

/** Applies a command, checks the result is sound, and checks the inverse really undoes it. */
function apply(scene: Scene, command: Command): Scene {
  const result = applyCommand(scene, command);
  expect(sceneProblems(result.scene)).toEqual([]);
  expect(applyCommand(result.scene, result.inverse).scene).toEqual(scene);
  return result.scene;
}

const order = (scene: Scene) => allNodes(scene).map((node) => node.id);

describe("insert_nodes", () => {
  it("adds a node at the end of the top level by default", () => {
    const scene = apply(tree({ a: null }), { type: "insert_nodes", nodes: [makeNode({ id: "b", name: "B" })], parent: null });
    expect(scene.roots).toEqual(["a", "b"]);
  });

  it("adds a whole tree under a parent at a position", () => {
    const nodes = [
      makeNode({ id: "x", name: "X", children: ["y", "z"] }),
      makeNode({ id: "y", name: "Y", parent: "x" }),
      makeNode({ id: "z", name: "Z", parent: "x" }),
    ];
    const scene = apply(tree({ a: null, b: "a", c: "a" }), { type: "insert_nodes", nodes, parent: "a", index: 1 });
    expect(order(scene)).toEqual(["a", "b", "x", "y", "z", "c"]);
    expect(scene.nodes.x!.parent).toBe("a");
  });

  it.each<[string, Command, RegExp]>([
    ["an ID that is taken", { type: "insert_nodes", nodes: [makeNode({ id: "a", name: "A" })], parent: null }, /already exists/],
    ["a parent that does not exist", { type: "insert_nodes", nodes: [makeNode({ id: "n", name: "N" })], parent: "nope" }, /no node with the ID "nope"/],
    ["a position past the end", { type: "insert_nodes", nodes: [makeNode({ id: "n", name: "N" })], parent: null, index: 5 }, /out of range/],
    ["two nodes with one ID", { type: "insert_nodes", nodes: [makeNode({ id: "n", name: "N" }), makeNode({ id: "n", name: "N" })], parent: null }, /appears twice/],
    [
      "two separate trees",
      { type: "insert_nodes", nodes: [makeNode({ id: "n", name: "N" }), makeNode({ id: "m", name: "M" })], parent: null },
      /"m" is not beneath "n"/,
    ],
    [
      "a child that is not included",
      { type: "insert_nodes", nodes: [makeNode({ id: "n", name: "N", children: ["m"] })], parent: null },
      /"m", which is not among the nodes to add/,
    ],
    [
      "a child that names another parent",
      { type: "insert_nodes", nodes: [makeNode({ id: "n", name: "N", children: ["m"] }), makeNode({ id: "m", name: "M", parent: "a" })], parent: null },
      /names "a" as its parent/,
    ],
    [
      "a model whose asset is missing",
      { type: "insert_nodes", nodes: [makeNode({ id: "n", name: "N", mesh: { type: "model", asset: "rock" } })], parent: null },
      /asset "rock", which does not exist/,
    ],
    ["an empty list", { type: "insert_nodes", nodes: [], parent: null }, /Invalid command/],
  ])("refuses %s", (_name, command, expected) => {
    expect(() => applyCommand(tree({ a: null }), command)).toThrow(CommandError);
    expect(() => applyCommand(tree({ a: null }), command)).toThrow(expected);
  });
});

describe("remove_node", () => {
  it("removes a node and everything beneath it, and undo puts it back in place", () => {
    const scene = apply(tree({ a: null, b: "a", c: "b", d: "a", e: null }), { type: "remove_node", id: "b" });
    expect(order(scene)).toEqual(["a", "d", "e"]);
  });

  it("refuses a node that does not exist", () => {
    expect(() => applyCommand(tree({ a: null }), { type: "remove_node", id: "zz" })).toThrow(/no node with the ID "zz"/);
  });
});

describe("move_node", () => {
  const scene = tree({ a: null, b: "a", c: "a", d: "a", e: null });

  it("moves under another parent", () => {
    const moved = apply(scene, { type: "move_node", id: "c", parent: "e" });
    expect(order(moved)).toEqual(["a", "b", "d", "e", "c"]);
    expect(moved.nodes.c!.parent).toBe("e");
  });

  it("moves to the top level at a position", () => {
    expect(apply(scene, { type: "move_node", id: "c", parent: null, index: 0 }).roots).toEqual(["c", "a", "e"]);
  });

  it("reorders within a parent, counting positions without the node itself", () => {
    expect(apply(scene, { type: "move_node", id: "b", parent: "a", index: 2 }).nodes.a!.children).toEqual(["c", "d", "b"]);
    expect(apply(scene, { type: "move_node", id: "d", parent: "a", index: 0 }).nodes.a!.children).toEqual(["d", "b", "c"]);
    expect(apply(scene, { type: "move_node", id: "b", parent: "a" }).nodes.a!.children).toEqual(["c", "d", "b"]);
  });

  it("changes nothing when the node is already there", () => {
    expect(applyCommand(scene, { type: "move_node", id: "c", parent: "a", index: 1 }).scene).toBe(scene);
  });

  it("refuses to move a node inside itself", () => {
    const deep = tree({ a: null, b: "a", c: "b" });
    expect(() => applyCommand(deep, { type: "move_node", id: "a", parent: "c" })).toThrow(/inside itself/);
    expect(() => applyCommand(deep, { type: "move_node", id: "a", parent: "a" })).toThrow(/inside itself/);
    expect(() => applyCommand(deep, { type: "move_node", id: "c", parent: "a", index: 3 })).toThrow(/out of range/);
  });
});

describe("update_node", () => {
  const scene = starterScene();

  it("replaces only the parts of the transform it names", () => {
    const updated = apply(scene, { type: "update_node", id: "box", patch: { transform: { position: [1, 2, 3] } } });
    expect(updated.nodes.box!.transform).toEqual({ position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] });
  });

  it("adds, replaces and removes components", () => {
    const lit = apply(scene, { type: "update_node", id: "box", patch: { light: { type: "point", color: "#ffffff", intensity: 5, castShadow: false } } });
    expect(lit.nodes.box!.light?.type).toBe("point");
    const bare = apply(lit, { type: "update_node", id: "box", patch: { mesh: null, material: null, name: "Lamp", visible: false } });
    expect(bare.nodes.box).toEqual({ ...lit.nodes.box!, name: "Lamp", visible: false, mesh: undefined, material: undefined });
    expect("mesh" in bare.nodes.box!).toBe(false);
  });

  it("leaves untouched nodes as the very same objects", () => {
    const updated = apply(scene, { type: "update_node", id: "box", patch: { name: "Crate" } });
    expect(updated.nodes.ground).toBe(scene.nodes.ground);
    expect(updated.roots).toBe(scene.roots);
    expect(updated.nodes.box!.transform).toBe(scene.nodes.box!.transform);
  });

  it("returns the same document when nothing would change", () => {
    const patch = { name: "Box", visible: true, transform: { position: [0, 0.5, 0] as const }, light: null };
    expect(applyCommand(scene, { type: "update_node", id: "box", patch }).scene).toBe(scene);
    expect(applyCommand(scene, { type: "update_node", id: "box", patch: {} }).scene).toBe(scene);
  });

  it("names every field of the patch in its undo, changed or not", () => {
    const { inverse } = applyCommand(scene, { type: "update_node", id: "box", patch: { name: "Box", transform: { position: [9, 9, 9], scale: [1, 1, 1] } } });
    expect(inverse).toEqual({ type: "update_node", id: "box", patch: { name: "Box", transform: { position: [0, 0.5, 0], scale: [1, 1, 1] } } });
  });

  it.each<[string, Command, RegExp]>([
    ["a number that is not finite", { type: "update_node", id: "box", patch: { transform: { position: [0, NaN, 0] } } }, /Invalid command/],
    ["a vector of the wrong length", { type: "update_node", id: "box", patch: { transform: { scale: [1, 1] as unknown as [number, number, number] } } }, /Invalid command/],
    ["a field that does not exist", { type: "update_node", id: "box", patch: { colour: "red" } as never }, /Invalid command/],
    ["a color that is not hex", { type: "update_node", id: "box", patch: { material: { color: "red", roughness: 1, metalness: 0 } } }, /color like "#ff8800"/],
    ["an empty name", { type: "update_node", id: "box", patch: { name: "" } }, /Invalid command/],
    ["an asset that does not exist", { type: "update_node", id: "box", patch: { mesh: { type: "model", asset: "rock" } } }, /uses the asset "rock", which does not exist/],
    ["a node that does not exist", { type: "update_node", id: "nope", patch: { name: "X" } }, /no node with the ID "nope"/],
  ])("refuses %s", (_name, command, expected) => {
    expect(() => applyCommand(scene, command)).toThrow(expected);
  });
});

describe("assets", () => {
  it("adds and removes an asset", () => {
    const scene = apply(starterScene(), { type: "add_asset", asset: ROCK });
    expect(scene.assets.rock).toEqual(ROCK);
    expect(apply(scene, { type: "remove_asset", id: "rock" }).assets).toEqual({});
  });

  it("refuses a duplicate, and refuses to remove an asset in use", () => {
    let scene = apply(starterScene(), { type: "add_asset", asset: ROCK });
    expect(() => applyCommand(scene, { type: "add_asset", asset: ROCK })).toThrow(/already exists/);
    scene = apply(scene, { type: "update_node", id: "box", patch: { mesh: { type: "model", asset: "rock" } } });
    expect(() => applyCommand(scene, { type: "remove_asset", id: "rock" })).toThrow(/still used by "Box"/);
    expect(() => applyCommand(scene, { type: "remove_asset", id: "gone" })).toThrow(/no asset/);
  });

  it("changes the name and the program of a model made by a program, and undoes exactly that", () => {
    const mug = { id: "mug", name: "Mug", type: "code", code: "return box(1, 1, 1);" } as const;
    const scene = apply(starterScene(), { type: "add_asset", asset: mug });
    const reworked = applyCommand(scene, { type: "update_asset", id: "mug", patch: { code: "return sphere(1);" } });
    expect(reworked.scene.assets["mug"]).toEqual({ ...mug, code: "return sphere(1);" });
    expect(reworked.inverse).toEqual({ type: "update_asset", id: "mug", patch: { code: mug.code } });
    expect(apply(reworked.scene, reworked.inverse)).toEqual(scene);

    const renamed = applyCommand(scene, { type: "update_asset", id: "mug", patch: { name: "Cup", code: mug.code } });
    expect(renamed.scene.assets["mug"]).toEqual({ ...mug, name: "Cup" });
    expect(renamed.inverse).toEqual({ type: "update_asset", id: "mug", patch: { name: "Mug" } });
    // Nothing to change leaves the very same document.
    expect(applyCommand(scene, { type: "update_asset", id: "mug", patch: { name: "Mug" } }).scene).toBe(scene);
  });

  it("refuses a program for an imported file, or for an asset that is not there", () => {
    const scene = apply(starterScene(), { type: "add_asset", asset: ROCK });
    expect(() => applyCommand(scene, { type: "update_asset", id: "rock", patch: { code: "return box(1, 1, 1);" } })).toThrow(/imported file/);
    expect(() => applyCommand(scene, { type: "update_asset", id: "gone", patch: { name: "Stone" } })).toThrow(/no asset/);
    expect(apply(scene, { type: "update_asset", id: "rock", patch: { name: "Stone" } }).assets["rock"]?.name).toBe("Stone");
  });
});

describe("update_scene", () => {
  it("renames the scene and changes parts of the environment", () => {
    const scene = starterScene();
    const updated = apply(scene, { type: "update_scene", patch: { name: "Level 1", environment: { background: "#000000" } } });
    expect(updated.name).toBe("Level 1");
    expect(updated.environment).toEqual({ ...scene.environment, background: "#000000" });
    expect(updated.nodes).toBe(scene.nodes);
    expect(applyCommand(updated, { type: "update_scene", patch: { name: "Level 1" } }).scene).toBe(updated);
  });
});

describe("batch", () => {
  it("applies every step, and its inverse undoes them in reverse", () => {
    const scene = apply(tree({ a: null }), {
      type: "batch",
      commands: [
        { type: "insert_nodes", nodes: [makeNode({ id: "b", name: "B" })], parent: null },
        { type: "move_node", id: "a", parent: "b" },
        { type: "update_node", id: "a", patch: { name: "Child" } },
      ],
    });
    expect(order(scene)).toEqual(["b", "a"]);
    expect(scene.nodes.a!.name).toBe("Child");
  });

  it("changes nothing if any step fails", () => {
    const scene = tree({ a: null });
    const command: Command = {
      type: "batch",
      commands: [
        { type: "update_node", id: "a", patch: { name: "Renamed" } },
        { type: "remove_node", id: "missing" },
      ],
    };
    expect(() => applyCommand(scene, command)).toThrow(CommandError);
    expect(scene.nodes.a!.name).toBe("A");
  });

  it("an empty batch changes nothing", () => {
    const scene = tree({ a: null });
    expect(applyCommand(scene, { type: "batch", commands: [] }).scene).toBe(scene);
  });
});

describe("applying commands", () => {
  it("never changes the document it was given", () => {
    const scene = deepFreeze(tree({ a: null, b: "a", c: null }));
    const commands: Command[] = [
      { type: "insert_nodes", nodes: [makeNode({ id: "n", name: "N" })], parent: "a", index: 0 },
      { type: "remove_node", id: "a" },
      { type: "move_node", id: "b", parent: "c" },
      { type: "update_node", id: "b", patch: { transform: { scale: [2, 2, 2] }, visible: false } },
      { type: "add_asset", asset: ROCK },
      { type: "update_scene", patch: { environment: { ambient: { color: "#112233", intensity: 0.2 } } } },
    ];
    for (const command of commands) expect(() => apply(scene, command)).not.toThrow();
  });

  it("describes commands and lists the nodes they touch", () => {
    const insert: Command = { type: "insert_nodes", nodes: [makeNode({ id: "n", name: "Tree" })], parent: null };
    const edit: Command = { type: "update_node", id: "a", patch: { name: "x", visible: true } };
    expect(describeCommand(insert)).toBe("Add Tree");
    expect(describeCommand(edit)).toBe("Edit name, visible");
    expect(describeCommand({ type: "batch", commands: [insert] })).toBe("Add Tree");
    expect(touchedNodes({ type: "batch", commands: [insert, edit, edit, { type: "remove_node", id: "z" }] })).toEqual(["n", "a"]);
  });

  it("stays sound, and undoes exactly, through a long run of random edits", () => {
    const random = seeded(42);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    let scene = starterScene();
    const start = scene;
    const inverses: Command[] = [];
    let applied = 0;
    let next = 0;

    for (let step = 0; step < 600; step++) {
      const ids = Object.keys(scene.nodes);
      const parent = random() < 0.3 || ids.length === 0 ? null : pick(ids);
      const roll = random();
      let command: Command;
      if (roll < 0.35 || ids.length === 0) {
        const id = `n${next++}`;
        const child = `n${next++}`;
        command = {
          type: "insert_nodes",
          nodes: [makeNode({ id, name: id, children: [child] }), makeNode({ id: child, name: child, parent: id })],
          parent,
          index: Math.floor(random() * 3),
        };
      } else if (roll < 0.5) {
        command = { type: "remove_node", id: pick(ids) };
      } else if (roll < 0.8) {
        command = { type: "move_node", id: pick(ids), parent, index: Math.floor(random() * 3) };
      } else {
        command = { type: "update_node", id: pick(ids), patch: { transform: { position: [Math.floor(random() * 10), 0, 0] }, visible: random() < 0.5 } };
      }
      try {
        const result = applyCommand(scene, command);
        scene = result.scene;
        inverses.push(result.inverse);
        applied++;
      } catch (error) {
        // Random commands are often impossible (a position out of range, a move into a
        // descendant). They must be refused cleanly, and must not have changed anything.
        expect(error).toBeInstanceOf(CommandError);
      }
      expect(sceneProblems(scene)).toEqual([]);
    }

    expect(applied).toBeGreaterThan(300);
    for (const inverse of inverses.reverse()) scene = applyCommand(scene, inverse).scene;
    expect(scene).toEqual(start);
  });
});

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

/** A small repeatable random number generator (mulberry32), so a failure can be replayed. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
