import { describe, expect, it } from "vitest";
import {
  allNodes,
  copySubtree,
  findNode,
  isSelfOrAncestor,
  makeNode,
  newId,
  parseScene,
  sceneProblems,
  starterScene,
  subtree,
  topLevelOnly,
  uniqueName,
  type Scene,
  type SceneNode,
} from "./doc";
import { tree } from "./testing";

describe("scene documents", () => {
  it("the starter scene is sound and survives a round trip through JSON", () => {
    const scene = starterScene();
    expect(sceneProblems(scene)).toEqual([]);
    expect(parseScene(JSON.parse(JSON.stringify(scene)))).toEqual(scene);
  });

  it("lists nodes in display order, parents before children", () => {
    const scene = tree({ a: null, b: "a", c: "b", d: "a", e: null });
    expect(allNodes(scene).map((node) => node.id)).toEqual(["a", "b", "c", "d", "e"]);
    expect(subtree(scene, "b").map((node) => node.id)).toEqual(["b", "c"]);
    expect(subtree(scene, "missing")).toEqual([]);
  });

  it("does not mistake built-in object properties for nodes", () => {
    const scene = tree({ a: null });
    expect(findNode(scene, "constructor")).toBeUndefined();
    expect(findNode(scene, "toString")).toBeUndefined();
    expect(findNode(scene, "__proto__")).toBeUndefined();
  });

  it("knows ancestors", () => {
    const scene = tree({ a: null, b: "a", c: "b", d: null });
    expect(isSelfOrAncestor(scene, "a", "c")).toBe(true);
    expect(isSelfOrAncestor(scene, "c", "c")).toBe(true);
    expect(isSelfOrAncestor(scene, "c", "a")).toBe(false);
    expect(isSelfOrAncestor(scene, "d", "c")).toBe(false);
  });

  it("keeps only the topmost of a selection", () => {
    const scene = tree({ a: null, b: "a", c: "b", d: null });
    expect(topLevelOnly(scene, ["c", "a", "d", "a", "gone"])).toEqual(["a", "d"]);
    expect(topLevelOnly(scene, ["c", "b"])).toEqual(["b"]);
  });

  it("makes names unique by counting", () => {
    const scene = tree({ box: null });
    expect(uniqueName(scene, "Sphere")).toBe("Sphere");
    expect(uniqueName(scene, "BOX")).toBe("BOX 2");
  });

  it("makes IDs that are not taken", () => {
    const taken = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = newId((candidate) => taken.has(candidate));
      expect(id).toMatch(/^[a-z0-9]{6}$/);
      taken.add(id);
    }
    expect(taken.size).toBe(200);
  });

  it("copies a subtree with fresh IDs and the same shape", () => {
    const scene = tree({ a: null, b: "a", c: "b", d: "a" });
    const copy = copySubtree(scene, "a");
    expect(copy).toHaveLength(4);
    const ids = copy.map((node) => node.id);
    expect(new Set(ids).size).toBe(4);
    expect(ids.some((id) => findNode(scene, id))).toBe(false);
    const [a, b, c, d] = copy as [SceneNode, SceneNode, SceneNode, SceneNode];
    expect(a.name).toBe("A 2");
    expect(a.children).toEqual([b.id, d.id]);
    expect(b.parent).toBe(a.id);
    expect(b.children).toEqual([c.id]);
    expect(c.parent).toBe(b.id);
    expect(b.name).toBe("B");
  });
});

describe("checking a document", () => {
  const sound = tree({ a: null, b: "a" });

  it("accepts a sound document", () => {
    expect(sceneProblems(sound)).toEqual([]);
  });

  it.each<[string, (scene: Scene) => Scene, RegExp]>([
    ["a child that does not exist", (s) => ({ ...s, nodes: { ...s.nodes, a: { ...s.nodes.a!, children: ["b", "ghost"] } } }), /"ghost", which does not exist/],
    ["a node nobody lists", (s) => ({ ...s, nodes: { ...s.nodes, lost: makeNode({ id: "lost", name: "Lost" }) } }), /"lost" is not reachable/],
    ["a parent that disagrees", (s) => ({ ...s, nodes: { ...s.nodes, b: { ...s.nodes.b!, parent: null } } }), /"b" is listed under "a" but says its parent is null/],
    ["a node listed twice", (s) => ({ ...s, roots: ["a", "a"] }), /"a" is listed more than once/],
    ["a key that is not the node's ID", (s) => ({ ...s, roots: ["a", "x"], nodes: { ...s.nodes, x: makeNode({ id: "y", name: "Y" }) } }), /stored as "x" has the ID "y"/],
    [
      "a loop",
      (s) => ({
        ...s,
        nodes: {
          ...s.nodes,
          p: makeNode({ id: "p", name: "P", parent: "q", children: ["q"] }),
          q: makeNode({ id: "q", name: "Q", parent: "p", children: ["p"] }),
        },
      }),
      /"p" is not reachable/,
    ],
    [
      "a missing asset",
      (s) => ({ ...s, nodes: { ...s.nodes, b: { ...s.nodes.b!, mesh: { type: "model", asset: "nope" } } } }),
      /uses the asset "nope", which does not exist/,
    ],
  ])("reports %s", (_name, damage, expected) => {
    expect(sceneProblems(damage(sound)).join("\n")).toMatch(expected);
  });

  it("refuses to load a document of the wrong shape or an inconsistent one", () => {
    expect(() => parseScene({ ...sound, version: 99 })).toThrow(/Not a scene this build can read/);
    expect(() => parseScene({ ...sound, extra: true })).toThrow(/Not a scene/);
    expect(() => parseScene({ ...sound, roots: [] })).toThrow(/inconsistent/);
    expect(() => parseScene(JSON.parse('{"version":1,"name":"x","roots":[],"nodes":{"__proto__":{}},"assets":{},"environment":{}}'))).toThrow();
  });
});
