import { describe, expect, it } from "vitest";
import { findAsset, findNode, sceneProblems } from "../../engine/scene/doc";
import { describeScene } from "./describe";
import { agentSetUp } from "./testing";

const MUG = `const cup = lathe([[0, 0], [0.4, 0], [0.45, 0.9], [0.4, 0.9], [0.36, 0.08], [0, 0.08]]).color("#e8e4da");
return group(cup, tube([[0.42, 0.7, 0], [0.75, 0.5, 0], [0.42, 0.25, 0]], 0.05));`;

const named = (scene: ReturnType<ReturnType<typeof agentSetUp>["scene"]>, name: string) => Object.values(scene.nodes).find((node) => node.name === name)!;
/** Lets what the library started in the background finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("create_model", () => {
  it("builds the model, adds it as one object and one undo step, and shows it", async () => {
    const { editor, view, call, scene } = agentSetUp();
    view.ground = [2.2, 0, -3.4];
    const outcome = await call("create_model", { name: "Mug", code: MUG });

    expect(outcome.isError).toBe(false);
    const mug = named(scene(), "Mug");
    const asset = findAsset(scene(), mug.mesh?.type === "model" ? mug.mesh.asset : "");
    expect(asset).toMatchObject({ name: "Mug", type: "code", code: MUG });
    expect(mug.transform.position).toEqual([2, 0, -3.5]);
    expect(sceneProblems(scene())).toEqual([]);
    expect(editor.getState().selection).toEqual([mug.id]);
    expect(editor.library.template(asset!.id)).toBeDefined();
    expect(editor.library.stats(asset!.id)?.bounds.max[1]).toBe(0.9);

    expect(outcome.content).toContain(`as the model asset ${asset!.id}`);
    expect(outcome.content).toContain("0.9 tall (y)");
    expect(outcome.content).toContain("Pictures of it, in this order: corner, front.");
    expect(outcome.images).toHaveLength(2);
    expect(view.captured).toEqual([{ views: ["corner", "front"], ids: [mug.id] }]);

    expect(editor.history.entries.map((entry) => [entry.label, entry.source])).toEqual([["Add Mug", "agent"]]);
    editor.undo();
    expect(scene().assets).toEqual({});
    expect(findNode(scene(), mug.id)).toBeUndefined();
  });

  it("lifts a model that was built around its centre, and leaves a given position alone", async () => {
    const { call, scene } = agentSetUp();
    await call("create_model", { name: "Ball", code: "return sphere(1);", scale: [2, 2, 2] });
    await call("create_model", { name: "Low", code: "return sphere(1);", position: [5, 0, 0], rotation: [0, 45, 0] });
    expect(named(scene(), "Ball").transform).toMatchObject({ position: [0, 2, 0], scale: [2, 2, 2] });
    expect(named(scene(), "Low").transform).toMatchObject({ position: [5, 0, 0], rotation: [0, 45, 0] });
  });

  it("adds nothing when the program is wrong, and says what to fix", async () => {
    const { editor, call, scene } = agentSetUp();
    const before = scene();
    const mistake = await call("create_model", { name: "Mug", code: "return box(1, 0, 1);" });
    const noParent = await call("create_model", { name: "Mug", code: MUG, parent: "nowhere" });
    expect(mistake).toMatchObject({ isError: true, content: expect.stringContaining("box(width, height, depth): height: Too small") as string });
    expect(noParent).toMatchObject({ isError: true, content: expect.stringContaining('no object with the id "nowhere"') as string });
    expect(scene()).toBe(before);
    expect(editor.history.entries).toHaveLength(0);
  });

  it("answers without pictures where there is no 3D view", async () => {
    const { call } = agentSetUp({ view: false });
    const outcome = await call("create_model", { name: "Mug", code: MUG });
    expect(outcome.isError).toBe(false);
    expect(outcome.images).toBeUndefined();
    expect(outcome.content).not.toContain("Pictures");
  });
});

describe("update_model and get_model", () => {
  const setUp = async () => {
    const made = agentSetUp();
    await made.call("create_model", { name: "Mug", code: MUG });
    const mug = named(made.scene(), "Mug");
    const assetId = mug.mesh?.type === "model" ? mug.mesh.asset : "";
    await made.call("add_objects", { objects: [{ kind: "model", asset: assetId, position: [3, 0, 0] }] });
    made.view.captured.length = 0;
    return { ...made, mug, assetId };
  };

  it("replaces the program for every object that draws the model, as one undo step", async () => {
    const { editor, view, call, scene, mug, assetId } = await setUp();
    const template = editor.library.template(assetId);
    const outcome = await call("update_model", { asset: assetId, code: "return box(1, 2, 1).align({ y: 'min' });", name: "Block" });

    expect(outcome.isError).toBe(false);
    expect(findAsset(scene(), assetId)).toMatchObject({ name: "Block", code: "return box(1, 2, 1).align({ y: 'min' });" });
    expect(editor.library.template(assetId)).not.toBe(template);
    expect(editor.library.stats(assetId)?.triangles).toBe(12);
    // The objects keep their place and their names.
    expect(findNode(scene(), mug.id)).toBe(mug);
    expect(outcome.content).toContain("2 tall (y)");
    expect(outcome.content).toContain("Drawn by 2 objects");
    expect(view.captured[0]?.ids).toHaveLength(2);
    expect(editor.history.entries.at(-1)).toMatchObject({ label: "Rework Block", source: "agent" });

    // Undo puts the old program back, and the model is built from it again.
    editor.undo();
    expect(findAsset(scene(), assetId)).toMatchObject({ name: "Mug", code: MUG });
    await settle();
    expect(editor.library.stats(assetId)?.bounds.max[1]).toBe(0.9);
  });

  it("keeps the model as it was when the new program is wrong, or is the same", async () => {
    const { editor, call, scene, assetId } = await setUp();
    const before = scene();
    const template = editor.library.template(assetId);
    const mistake = await call("update_model", { asset: assetId, code: "return nothing;" });
    const same = await call("update_model", { asset: assetId, code: MUG });
    const unknown = await call("update_model", { asset: "nope", code: MUG });
    expect(mistake).toMatchObject({ isError: true, content: expect.stringContaining("nothing is not defined") as string });
    expect(same).toMatchObject({ isError: true, content: expect.stringContaining("already has") as string });
    expect(unknown).toMatchObject({ isError: true, content: expect.stringContaining(`The models you built are: ${assetId} (Mug).`) as string });
    expect(scene()).toBe(before);
    expect(editor.library.template(assetId)).toBe(template);
  });

  it("reads a model's program back, and lists built models in the scene description", async () => {
    const { call, scene, assetId } = await setUp();
    const outcome = await call("get_model", { asset: assetId });
    expect(outcome.content).toContain(`Model asset ${assetId} ("Mug"), drawn by`);
    expect(outcome.content).toContain(MUG);
    expect(describeScene(scene())).toContain(`Models you built (asset ids): ${assetId} (Mug)`);
    expect(describeScene(scene())).toContain(`model pos=[3, 0, 0] asset=${assetId}`);
  });

  it("refuses to recolor a model through update_objects, and says where its colors live", async () => {
    const { call, mug } = await setUp();
    const outcome = await call("update_objects", { changes: [{ id: mug.id, color: "#ff0000" }] });
    expect(outcome).toMatchObject({ isError: true, content: expect.stringContaining("change them in its program with update_model") as string });
  });
});
