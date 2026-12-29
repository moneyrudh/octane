import { BoxGeometry, Mesh, MeshStandardMaterial, type Object3D } from "three";
import { describe, expect, it } from "vitest";
import { AssetLibrary, MemoryAssetStorage } from "../engine/render/assets";
import { childrenOf, findNode, sceneProblems, starterScene, type Scene, type Vec3 } from "../engine/scene/doc";
import { worldPosition } from "../engine/scene/math";
import { tree } from "../engine/scene/testing";
import { Editor, type ViewLink } from "./store";

/** Stands in for the glTF parser: any bytes become a box one unit across, centred on its origin. */
const fakeParse = (): Promise<Object3D> => Promise.resolve(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));

function editorWith(scene: Scene = starterScene()) {
  const storage = new MemoryAssetStorage();
  const editor = new Editor(scene, new AssetLibrary(storage, fakeParse));
  return { editor, storage };
}

class FakeView implements ViewLink {
  focused: (readonly string[])[] = [];
  revealed: (readonly string[])[] = [];
  ground: Vec3 = [0, 0, 0];
  focus(ids: readonly string[] = []): void {
    this.focused.push(ids);
  }
  reveal(ids: readonly string[]): void {
    this.revealed.push(ids);
  }
  groundPoint(): Vec3 {
    return this.ground;
  }
  capture(): [] {
    return [];
  }
  showGame(): void {}
  pose(): void {}
}

const names = (editor: Editor, parent: string | null = null) => childrenOf(editor.getState().scene, parent).map((id) => findNode(editor.getState().scene, id)!.name);
const glb = (name: string) => new File([new Uint8Array([1, 2, 3])], name);

describe("selection", () => {
  it("replaces the selection on a click and clears it on a click on nothing", () => {
    const { editor } = editorWith();
    editor.pick("box");
    editor.pick("ground");
    expect(editor.getState().selection).toEqual(["ground"]);
    editor.pick(null);
    expect(editor.getState().selection).toEqual([]);
  });

  it("adds and removes nodes with an extending click, and keeps the selection on an extending click on nothing", () => {
    const { editor } = editorWith();
    editor.pick("box");
    editor.pick("ground", true);
    expect(editor.getState().selection).toEqual(["box", "ground"]);
    editor.pick(null, true);
    expect(editor.getState().selection).toEqual(["box", "ground"]);
    editor.pick("box", true);
    expect(editor.getState().selection).toEqual(["ground"]);
  });

  it("ignores IDs that are not in the scene", () => {
    const { editor } = editorWith();
    editor.select(["box", "ghost", "box"]);
    expect(editor.getState().selection).toEqual(["box"]);
  });

  it("selects every node, in the order of the tree", () => {
    const { editor } = editorWith(tree({ a: null, b: "a", c: null }));
    editor.selectAll();
    expect(editor.getState().selection).toEqual(["a", "b", "c"]);
  });

  it("does not tell subscribers when nothing changed", () => {
    const { editor } = editorWith();
    editor.select(["box"]);
    let calls = 0;
    editor.subscribe(() => calls++);
    editor.select(["box"]);
    editor.setTool("move");
    editor.updateNode("box", { name: "Box" });
    expect(calls).toBe(0);
  });
});

describe("adding and removing", () => {
  it("adds a primitive resting on the ground where the view is looking, and selects it", () => {
    const { editor } = editorWith();
    const view = new FakeView();
    view.ground = [3.2, 0, -1.8];
    editor.attachView(view);
    editor.addPrimitive("sphere");

    const { scene, selection, undoLabel } = editor.getState();
    const added = findNode(scene, selection[0]!)!;
    expect(added.name).toBe("Sphere");
    expect(added.transform.position).toEqual([3, 0.5, -2]);
    expect(added.mesh).toEqual({ type: "primitive", shape: "sphere" });
    expect(undoLabel).toBe("Add Sphere");
  });

  it("gives a second node of a kind a different name", () => {
    const { editor } = editorWith();
    editor.addPrimitive("box");
    expect(names(editor)).toContain("Box 2");
  });

  it("adds lights and groups", () => {
    const { editor } = editorWith(tree({}));
    editor.addLight("directional");
    editor.addLight("point");
    editor.addEmpty();
    expect(names(editor)).toEqual(["Sun", "Light", "Group"]);
    expect(sceneProblems(editor.getState().scene)).toEqual([]);
  });

  it("deletes the selection in one step, and undo brings it back selected", () => {
    const { editor } = editorWith(tree({ a: null, b: "a", c: null }));
    editor.select(["a", "b", "c"]);
    editor.deleteSelection();
    expect(editor.getState().scene.roots).toEqual([]);
    expect(editor.getState().selection).toEqual([]);
    expect(editor.getState().undoLabel).toBe("Delete 2 objects");

    editor.undo();
    expect(editor.getState().scene).toEqual(tree({ a: null, b: "a", c: null }));
    expect(editor.getState().selection).toEqual(["a", "c"]);
    expect(editor.getState().redoLabel).toBe("Delete 2 objects");
  });

  it("duplicates each selected node right after the original and selects the copies", () => {
    const { editor } = editorWith(tree({ a: null, a1: "a", b: null }));
    editor.select(["b", "a"]);
    editor.duplicateSelection();

    const { scene, selection } = editor.getState();
    expect(names(editor)).toEqual(["A", "A 2", "B", "B 2"]);
    expect(selection.map((id) => findNode(scene, id)!.name)).toEqual(["A 2", "B 2"]);
    expect(names(editor, selection[0])).toEqual(["A1"]);
    expect(sceneProblems(scene)).toEqual([]);

    editor.undo();
    expect(names(editor)).toEqual(["A", "B"]);
  });

  it("copies a node once when it and its child are both selected", () => {
    const { editor } = editorWith(tree({ a: null, a1: "a" }));
    editor.select(["a", "a1"]);
    editor.duplicateSelection();
    expect(Object.keys(editor.getState().scene.nodes)).toHaveLength(4);
  });
});

describe("editing", () => {
  it("renames a node, trimming the name and ignoring an empty one", () => {
    const { editor } = editorWith();
    editor.rename("box", "  Crate  ");
    expect(findNode(editor.getState().scene, "box")!.name).toBe("Crate");
    editor.rename("box", "   ");
    expect(findNode(editor.getState().scene, "box")!.name).toBe("Crate");
  });

  it("hides several nodes in one step", () => {
    const { editor } = editorWith();
    editor.setVisible(["box", "ground"], false);
    expect(findNode(editor.getState().scene, "box")!.visible).toBe(false);
    expect(findNode(editor.getState().scene, "ground")!.visible).toBe(false);
    editor.undo();
    expect(findNode(editor.getState().scene, "ground")!.visible).toBe(true);
  });

  it("turns a whole drag into one undo step", () => {
    const { editor } = editorWith();
    const before = findNode(editor.getState().scene, "box")!.transform.position;
    editor.beginGesture();
    for (const x of [1, 2, 3]) editor.transform([{ id: "box", transform: { position: [x, 0.5, 0] } }]);
    editor.endGesture();

    expect(editor.history.entries).toHaveLength(1);
    expect(editor.getState().undoLabel).toBe("Move Box");
    editor.undo();
    expect(findNode(editor.getState().scene, "box")!.transform.position).toEqual(before);
    editor.redo();
    expect(findNode(editor.getState().scene, "box")!.transform.position).toEqual([3, 0.5, 0]);
  });

  it("keeps two drags as two undo steps", () => {
    const { editor } = editorWith();
    for (const x of [1, 2]) {
      editor.beginGesture();
      editor.transform([{ id: "box", transform: { position: [x, 0.5, 0] } }]);
      editor.endGesture();
    }
    expect(editor.history.entries).toHaveLength(2);
    editor.undo();
    expect(findNode(editor.getState().scene, "box")!.transform.position).toEqual([1, 0.5, 0]);
  });

  it("keeps edits outside a gesture as separate steps", () => {
    const { editor } = editorWith();
    editor.updateNode("box", { name: "One" });
    editor.updateNode("box", { name: "Two" });
    expect(editor.history.entries).toHaveLength(2);
  });

  it("moves several nodes with one command, named after the tool", () => {
    const { editor } = editorWith();
    editor.setTool("rotate");
    editor.transform([
      { id: "box", transform: { rotation: [0, 90, 0] } },
      { id: "ground", transform: { rotation: [0, 90, 0] } },
    ]);
    expect(editor.getState().undoLabel).toBe("Rotate 2 objects");
    expect(editor.history.entries).toHaveLength(1);
  });

  it("shows a message instead of throwing when a command cannot be applied", () => {
    const { editor } = editorWith();
    expect(editor.execute({ type: "remove_node", id: "ghost" })).toBe(false);
    expect(editor.getState().notice?.kind).toBe("error");
    editor.dismissNotice();
    expect(editor.getState().notice).toBeUndefined();
  });

  it("selects what an undo or redo changed", () => {
    const { editor } = editorWith();
    editor.updateNode("box", { name: "Crate" });
    editor.select(["ground"]);
    editor.undo();
    expect(editor.getState().selection).toEqual(["box"]);
    editor.select([]);
    editor.redo();
    expect(editor.getState().selection).toEqual(["box"]);
  });
});

describe("moving nodes in the tree", () => {
  it("reorders siblings", () => {
    const { editor } = editorWith(tree({ a: null, b: null, c: null }));
    editor.moveNodes(["c"], null, "a");
    expect(editor.getState().scene.roots).toEqual(["c", "a", "b"]);
    editor.moveNodes(["c"], null, null);
    expect(editor.getState().scene.roots).toEqual(["a", "b", "c"]);
  });

  it("keeps several moved nodes in their tree order", () => {
    const { editor } = editorWith(tree({ a: null, b: null, c: null, d: null }));
    editor.moveNodes(["d", "b"], null, "a");
    expect(editor.getState().scene.roots).toEqual(["b", "d", "a", "c"]);
    expect(editor.history.entries).toHaveLength(1);
  });

  it("puts a node under a new parent without moving it in the scene", () => {
    const { editor } = editorWith(tree({ a: null, b: null }));
    editor.updateNode("a", { transform: { position: [5, 0, 0], rotation: [0, 90, 0], scale: [2, 2, 2] } });
    editor.updateNode("b", { transform: { position: [1, 2, 3] } });
    editor.moveNodes(["b"], "a", null);

    const { scene } = editor.getState();
    expect(childrenOf(scene, "a")).toEqual(["b"]);
    const [x, y, z] = worldPosition(scene, "b");
    expect(x).toBeCloseTo(1);
    expect(y).toBeCloseTo(2);
    expect(z).toBeCloseTo(3);

    editor.undo();
    expect(editor.getState().scene.roots).toEqual(["a", "b"]);
    expect(findNode(editor.getState().scene, "b")!.transform.position).toEqual([1, 2, 3]);
  });

  it("refuses to put a node inside itself or one of its own descendants", () => {
    const { editor } = editorWith(tree({ a: null, a1: "a", b: null }));
    editor.moveNodes(["a"], "a1", null);
    editor.moveNodes(["a"], "a", null);
    expect(editor.getState().scene).toEqual(tree({ a: null, a1: "a", b: null }));
    expect(editor.history.entries).toHaveLength(0);
  });

  it("moves a parent and leaves its selected child inside it", () => {
    const { editor } = editorWith(tree({ a: null, a1: "a", b: null }));
    editor.moveNodes(["a", "a1"], "b", null);
    const { scene } = editor.getState();
    expect(childrenOf(scene, "b")).toEqual(["a"]);
    expect(childrenOf(scene, "a")).toEqual(["a1"]);
  });

  it("records nothing when a node is dropped where it already is", () => {
    const { editor } = editorWith(tree({ a: null, b: null }));
    editor.moveNodes(["a"], null, "b");
    expect(editor.history.entries).toHaveLength(0);
  });
});

describe("the scene as a whole", () => {
  it("renames the scene and edits its environment", () => {
    const { editor } = editorWith();
    editor.renameScene("  Island ");
    editor.updateScene({ environment: { background: "#000000" } });
    expect(editor.getState().scene.name).toBe("Island");
    expect(editor.getState().scene.environment.background).toBe("#000000");
  });

  it("starts a new scene in one step that undo reverses", async () => {
    const { editor } = editorWith(tree({ a: null, a1: "a" }));
    await editor.importFiles([glb("tree.glb")]);
    const before = editor.getState().scene;

    editor.newScene();
    expect(editor.getState().scene).toEqual(starterScene());
    expect(editor.getState().selection).toEqual([]);

    editor.undo();
    expect(editor.getState().scene).toEqual(before);
  });
});

describe("imported models", () => {
  it("imports a file as an asset and a node standing on the ground, in one undo step", async () => {
    const { editor, storage } = editorWith(tree({}));
    const view = new FakeView();
    editor.attachView(view);
    await editor.importFiles([glb("Oak Tree.glb")], [4, 0, 2]);

    const { scene, selection, undoLabel } = editor.getState();
    const [asset] = Object.values(scene.assets);
    const node = findNode(scene, selection[0]!)!;
    expect(asset).toMatchObject({ name: "Oak Tree.glb", format: "glb", size: 3 });
    expect(node.name).toBe("Oak Tree");
    expect(node.mesh).toEqual({ type: "model", asset: asset!.id });
    // The fake model is centred on its origin, so half of it would be under the ground.
    expect(node.transform.position).toEqual([4, 0.5, 2]);
    expect(undoLabel).toBe("Import Oak Tree.glb");
    expect(await storage.keys()).toEqual([asset!.id]);
    expect(view.revealed).toEqual([[node.id]]);

    editor.undo();
    expect(editor.getState().scene).toEqual(tree({}));
  });

  it("refuses a file that is not a model", async () => {
    const { editor, storage } = editorWith(tree({}));
    await editor.importFiles([glb("notes.txt")]);
    expect(editor.getState().notice).toMatchObject({ kind: "error" });
    expect(editor.getState().notice!.text).toContain("notes.txt");
    expect(editor.getState().scene).toEqual(tree({}));
    expect(await storage.keys()).toEqual([]);
  });

  it("reports a file that cannot be parsed and leaves the scene alone", async () => {
    const storage = new MemoryAssetStorage();
    const editor = new Editor(tree({}), new AssetLibrary(storage, () => Promise.reject(new Error("not a glTF file"))));
    await editor.importFiles([glb("broken.glb")]);
    expect(editor.getState().notice!.text).toContain("not a glTF file");
    expect(editor.getState().scene).toEqual(tree({}));
    expect(await storage.keys()).toEqual([]);
  });

  it("places an asset again, counts its uses, and removes it only when unused", async () => {
    const { editor } = editorWith(tree({}));
    await editor.importFiles([glb("rock.glb")]);
    const assetId = Object.keys(editor.getState().scene.assets)[0]!;
    editor.placeAsset(assetId, [1, 0, 1]);
    expect(names(editor)).toEqual(["rock", "rock 2"]);
    expect(editor.usesOf(assetId)).toBe(2);

    editor.removeAsset(assetId);
    expect(editor.getState().notice?.kind).toBe("error");
    expect(editor.getState().scene.assets[assetId]).toBeDefined();

    editor.selectAll();
    editor.deleteSelection();
    editor.removeAsset(assetId);
    expect(editor.getState().scene.assets).toEqual({});
    editor.undo();
    expect(editor.getState().scene.assets[assetId]).toBeDefined();
  });
});

describe("the view", () => {
  it("frames the selection on request and works without a view", () => {
    const { editor } = editorWith();
    editor.focusSelection();
    const view = new FakeView();
    editor.attachView(view);
    editor.select(["box"]);
    editor.focusSelection();
    expect(view.focused).toEqual([["box"]]);
  });
});

describe("how a change is shown", () => {
  const touch = (editor: Editor) => editor.getState().touch!;

  it("gives the agent's edits the full effect and names what they changed", () => {
    const { editor } = editorWith();
    const before = editor.getState().scene;
    editor.executeForAgent({ type: "update_node", id: "box", patch: { transform: { position: [2, 0.5, 0] } } });

    expect(touch(editor)).toMatchObject({ style: "clear", ids: ["box"], removed: [] });
    expect(touch(editor).before).toBe(before);
  });

  it("eases the user's own single edit without drawing attention to it", () => {
    const { editor } = editorWith();
    editor.updateNode("box", { transform: { position: [2, 0.5, 0] } });
    expect(touch(editor)).toMatchObject({ style: "ease", ids: [] });
  });

  it("shows nothing while the user is dragging, so nothing lags behind their hand", () => {
    const { editor } = editorWith();
    editor.beginGesture();
    editor.transform([{ id: "box", transform: { position: [1, 0.5, 0] } }]);
    expect(touch(editor).style).toBe("none");
    editor.endGesture();
    editor.updateNode("box", { transform: { position: [3, 0.5, 0] } });
    expect(touch(editor).style).toBe("ease");
  });

  it("gives what the user adds or removes the full effect, and lists what was removed", () => {
    const { editor } = editorWith();
    editor.addPrimitive("sphere");
    const added = editor.getState().selection[0]!;
    expect(touch(editor)).toMatchObject({ style: "clear", ids: [added] });

    editor.select(["box"]);
    editor.deleteSelection();
    expect(touch(editor).style).toBe("clear");
    expect(touch(editor).removed.map((node) => node.id)).toEqual(["box"]);
  });

  it("lists only the top of a removed group", () => {
    const { editor } = editorWith(tree({ group: null, child: "group", other: null }));
    editor.select(["group"]);
    editor.deleteSelection();
    expect(touch(editor).removed.map((node) => node.id)).toEqual(["group"]);
  });

  it("keeps undo and redo quiet, and a new scene without any effect", () => {
    const { editor } = editorWith();
    editor.updateNode("box", { transform: { position: [2, 0.5, 0] } });
    editor.undo();
    expect(touch(editor)).toMatchObject({ style: "quiet", ids: ["box"] });
    editor.redo();
    expect(touch(editor).style).toBe("quiet");
    editor.newScene();
    expect(touch(editor).style).toBe("none");
  });

  it("counts every change, so two in a row can be told apart", () => {
    const { editor } = editorWith();
    editor.updateNode("box", { name: "A" });
    const first = touch(editor).stamp;
    editor.updateNode("box", { name: "B" });
    expect(touch(editor).stamp).toBe(first + 1);
  });
});

describe("the agent's turn", () => {
  const sphere = (id: string, parent: string | null = null) => ({ type: "insert_nodes" as const, nodes: [{ ...starterScene().nodes.box!, id, name: id, parent, children: [] }], parent });
  const positionOf = (editor: Editor, id: string) => findNode(editor.getState().scene, id)!.transform.position;

  it("locks what the agent touches to the user until the turn ends, and nothing else", () => {
    const { editor } = editorWith();
    editor.beginTurn();
    editor.executeForAgent({ type: "update_node", id: "box", patch: { transform: { position: [2, 0.5, 0] } } });

    expect(editor.isLocked("box")).toBe(true);
    expect(editor.isLocked("ground")).toBe(false);
    editor.updateNode("box", { transform: { position: [9, 0.5, 0] } });
    expect(positionOf(editor, "box")).toEqual([2, 0.5, 0]);
    expect(editor.getState().notice?.text).toBe("Box is locked while the agent works on it.");
    // What the agent has not touched is still the user's.
    editor.updateNode("ground", { name: "Lawn" });
    expect(findNode(editor.getState().scene, "ground")!.name).toBe("Lawn");

    editor.endTurn();
    expect(editor.isLocked("box")).toBe(false);
    editor.updateNode("box", { transform: { position: [9, 0.5, 0] } });
    expect(positionOf(editor, "box")).toEqual([9, 0.5, 0]);
  });

  it("locks everything inside a group the agent holds, and the groups it would be removed with", () => {
    const { editor } = editorWith(tree({ outer: null, held: "outer", inner: "held", other: null }));
    editor.beginTurn();
    editor.executeForAgent({ type: "update_node", id: "held", patch: { name: "Held" } });

    expect(editor.isLocked("inner")).toBe(true);
    expect(editor.isLocked("outer")).toBe(false);
    editor.updateNode("inner", { name: "x" });
    expect(findNode(editor.getState().scene, "inner")!.name).toBe("INNER");
    // Deleting the group around it would take the agent's object with it.
    editor.select(["outer"]);
    editor.deleteSelection();
    expect(findNode(editor.getState().scene, "outer")).toBeDefined();
    // Nothing can be put into it either.
    expect(editor.execute(sphere("extra", "held"))).toBe(false);
  });

  it("locks what the agent adds", () => {
    const { editor } = editorWith();
    editor.beginTurn();
    editor.executeForAgent(sphere("ball"));
    expect(editor.isLocked("ball")).toBe(true);
  });

  it("locks what the agent takes hold of before changing it, and only during a turn", () => {
    const { editor } = editorWith();
    editor.hold(["box"]);
    expect(editor.isLocked("box")).toBe(false);

    editor.beginTurn();
    editor.hold(["box", "no-such-object"]);
    expect([...editor.getState().locks]).toEqual(["box"]);
    editor.updateNode("box", { name: "Crate" });
    expect(findNode(editor.getState().scene, "box")!.name).toBe("Box");
  });

  it("locks every object that uses a script the agent reads or rewrites", () => {
    const { editor } = editorWith();
    expect(editor.execute({ type: "add_asset", asset: { id: "spin", type: "script", name: "Spin", code: "function update() {}" } })).toBe(true);
    editor.updateNode("box", { scripts: [{ asset: "spin", props: {} }] });
    expect(findNode(editor.getState().scene, "box")!.scripts).toHaveLength(1);

    editor.beginTurn();
    editor.holdAsset("spin");
    expect([...editor.getState().locks]).toEqual(["box"]);
    editor.endTurn();

    editor.beginTurn();
    editor.executeForAgent({ type: "update_asset", id: "spin", patch: { code: "// faster" } });
    expect([...editor.getState().locks]).toEqual(["box"]);
  });

  it("holds undo and redo until the turn is over", () => {
    const { editor } = editorWith();
    editor.updateNode("box", { name: "Crate" });
    editor.beginTurn();
    editor.undo();
    expect(findNode(editor.getState().scene, "box")!.name).toBe("Crate");
    expect(editor.getState().notice?.text).toContain("Undo waits");
    editor.endTurn();
    editor.undo();
    expect(findNode(editor.getState().scene, "box")!.name).toBe("Box");
  });

  it("keeps what the user did during the turn, to tell the agent once", () => {
    const { editor } = editorWith();
    editor.beginTurn();
    editor.beginGesture();
    for (const x of [1, 2, 3]) editor.transform([{ id: "box", transform: { position: [x, 0.5, 0] } }]);
    editor.endGesture();
    editor.select(["ground"]);
    editor.deleteSelection();

    expect(editor.takeUserEdits()).toEqual(["Move Box", "Delete Ground"]);
    expect(editor.takeUserEdits()).toEqual([]);
  });

  it("refuses the agent's change to an object the user changed since the agent last saw it, once", () => {
    const { editor } = editorWith();
    editor.beginTurn();
    editor.updateNode("box", { transform: { position: [5, 0.5, 0] } }, "Move Box");
    const change = { type: "update_node" as const, id: "box", patch: { transform: { position: [-5, 0.5, 0] as const } } };

    expect(() => editor.executeForAgent(change)).toThrow(/the user changed this while you were working. Box \(box\): Move Box/);
    expect(positionOf(editor, "box")).toEqual([5, 0.5, 0]);
    // Now it has been told, so the same call goes through if it is sent again.
    editor.executeForAgent(change);
    expect(positionOf(editor, "box")).toEqual([-5, 0.5, 0]);
  });

  it("lets the agent act on what the user changed once the agent has been told", () => {
    const { editor } = editorWith();
    editor.beginTurn();
    editor.updateNode("box", { name: "Crate" });
    editor.takeUserEdits();
    editor.executeForAgent({ type: "update_node", id: "box", patch: { name: "Chest" } });
    expect(findNode(editor.getState().scene, "box")!.name).toBe("Chest");
  });

  it("takes back a whole turn as one undo step, and leaves what the user did meanwhile", () => {
    const { editor } = editorWith();
    editor.beginTurn();
    editor.executeForAgent(sphere("ball"));
    editor.updateNode("ground", { name: "Lawn" });
    editor.executeForAgent({ type: "update_node", id: "box", patch: { name: "Crate" } });
    editor.endTurn(false);
    expect(editor.getState().lastTurn).toEqual({ steps: 2, finished: false });

    expect(editor.undoTurn()).toBe(true);
    const { scene, lastTurn, undoLabel } = editor.getState();
    expect(findNode(scene, "ball")).toBeUndefined();
    expect(findNode(scene, "box")!.name).toBe("Box");
    expect(findNode(scene, "ground")!.name).toBe("Lawn");
    expect(lastTurn).toBeUndefined();
    expect(undoLabel).toBe("Undo the agent's turn");
    // And that can be undone in turn.
    editor.undo();
    expect(findNode(editor.getState().scene, "ball")).toBeDefined();
  });

  it("offers nothing to take back after a turn that changed nothing", () => {
    const { editor } = editorWith();
    editor.beginTurn();
    editor.endTurn();
    expect(editor.getState().lastTurn).toBeUndefined();
    expect(editor.undoTurn()).toBe(false);
  });
});
