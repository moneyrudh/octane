import { describe, expect, it } from "vitest";
import { toolSpec } from "../../agent/tools";
import { childrenOf, findNode, sceneProblems } from "../../engine/scene/doc";
import { worldPosition } from "../../engine/scene/math";
import { WORDS } from "../words";
import { systemPrompt } from "./prompt";
import { agentSetUp } from "./testing";
import { sceneTools } from "./tools";

const named = (scene: ReturnType<ReturnType<typeof agentSetUp>["scene"]>, name: string) => Object.values(scene.nodes).find((node) => node.name === name)!;

describe("add_objects", () => {
  it("adds a shape on the ground where the user is looking, in its kind's color, and selects it", async () => {
    const { editor, view, call, scene } = agentSetUp();
    view.ground = [3.2, 0, -1.9];
    const outcome = await call("add_objects", { objects: [{ kind: "sphere", scale: [2, 2, 2] }] });

    const sphere = named(scene(), "Sphere");
    expect(outcome.isError).toBe(false);
    expect(outcome.content).toContain(`- ${sphere.id} "Sphere" sphere pos=[3, 1, -2] scale=[2, 2, 2] color=#ffc531 finish=satin`);
    expect(editor.getState().selection).toEqual([sphere.id]);
    expect(view.revealed).toEqual([[sphere.id]]);
    expect(editor.history.entries.at(-1)).toMatchObject({ label: "Add Sphere", source: "agent" });
  });

  it("builds a group with its parts in one call, as one undo step", async () => {
    const { editor, call, scene } = agentSetUp();
    const outcome = await call("add_objects", {
      objects: [
        { kind: "group", id: "tree", name: "Tree", position: [2, 0, 0] },
        { kind: "cylinder", parent: "tree", name: "Trunk", position: [0, 0.5, 0], scale: [0.3, 1, 0.3], color: "#8A5A3C", finish: "matte" },
        { kind: "cone", parent: "tree", name: "Leaves", position: [0, 1.6, 0], scale: [1.2, 1.4, 1.2], color: "#2fa36b" },
      ],
    });

    expect(outcome.isError).toBe(false);
    expect(sceneProblems(scene())).toEqual([]);
    expect(childrenOf(scene(), "tree").map((id) => findNode(scene(), id)!.name)).toEqual(["Trunk", "Leaves"]);
    expect(named(scene(), "Trunk").material).toEqual({ color: "#8a5a3c", roughness: 0.9, metalness: 0 });
    expect(worldPosition(scene(), named(scene(), "Leaves").id)).toEqual([2, 1.6, 0]);
    expect(editor.getState().selection).toEqual(["tree"]);
    expect(outcome.content.split("\n").slice(0, 3)).toEqual(["Added 3 objects:", '- tree "Tree" group pos=[2, 0, 0]', expect.stringMatching(/^ {2}- \w+ "Trunk" cylinder /)]);

    editor.undo();
    expect(findNode(scene(), "tree")).toBeUndefined();
    expect(Object.keys(scene().nodes)).toHaveLength(3);
  });

  it("adds lights with sensible defaults", async () => {
    const { call, scene } = agentSetUp();
    await call("add_objects", { objects: [{ kind: "sun", color: "#ffb070" }, { kind: "light", intensity: 4, shadows: true }] });

    expect(named(scene(), "Sun 2")).toMatchObject({ light: { type: "directional", color: "#ffb070", intensity: 2, castShadow: true }, transform: { rotation: [-50, 30, 0] } });
    expect(named(scene(), "Light")).toMatchObject({ light: { type: "point", intensity: 4, castShadow: true }, transform: { position: [0, 2, 0] } });
  });

  it("changes nothing when one object is wrong, and says which and why", async () => {
    const { editor, call, scene } = agentSetUp();
    const before = scene();
    const wrongField = await call("add_objects", { objects: [{ kind: "box" }, { kind: "group", finish: "metal" }] });
    const wrongParent = await call("add_objects", { objects: [{ kind: "box", parent: "nowhere" }] });
    const takenId = await call("add_objects", { objects: [{ kind: "box", id: "ground" }] });
    const noAsset = await call("add_objects", { objects: [{ kind: "model" }] });

    expect(wrongField).toMatchObject({ isError: true, content: expect.stringContaining("objects[1]: finish, roughness and metalness are for shapes, and this is a group.") as string });
    expect(wrongParent.content).toContain('objects[0]: There is no node with the ID "nowhere".');
    expect(takenId.content).toContain("already exists");
    expect(noAsset.content).toContain("There are none yet. Build one with create_model");
    expect(scene()).toBe(before);
    expect(editor.history.entries).toHaveLength(0);
  });

  it("refuses arguments that do not fit the schema before touching the scene", async () => {
    const { call, scene } = agentSetUp();
    const before = scene();
    const outcome = await call("add_objects", { objects: [{ kind: "pyramid", position: [0, 0] }] });
    expect(outcome.isError).toBe(true);
    expect(outcome.content).toContain("Invalid arguments for add_objects");
    expect(scene()).toBe(before);
  });
});

describe("update_objects", () => {
  it("changes only the fields it is given, for several objects in one undo step", async () => {
    const { editor, call, scene } = agentSetUp();
    const outcome = await call("update_objects", {
      changes: [
        { id: "box", name: "Crate", scale: [2, 2, 2], position: [0, 1, 0], color: "#E5484D" },
        { id: "sun", color: "#ffb070", intensity: 1.2, rotation: [-20, 60, 0] },
        { id: "ground", visible: false },
      ],
    });

    expect(outcome.isError).toBe(false);
    expect(findNode(scene(), "box")).toMatchObject({ name: "Crate", transform: { position: [0, 1, 0], rotation: [0, 0, 0], scale: [2, 2, 2] }, material: { color: "#e5484d", roughness: 0.7 } });
    expect(findNode(scene(), "sun")).toMatchObject({ light: { color: "#ffb070", intensity: 1.2, castShadow: true }, transform: { position: [6, 10, 4], rotation: [-20, 60, 0] } });
    expect(findNode(scene(), "ground")!.visible).toBe(false);
    expect(outcome.content).toContain('- box "Crate" box pos=[0, 1, 0] scale=[2, 2, 2] color=#e5484d roughness=0.7 metalness=0');
    expect(editor.history.entries).toHaveLength(1);
    expect(editor.history.entries[0]).toMatchObject({ label: "Edit 3 objects", source: "agent" });
  });

  it("sets a named finish, and lets roughness override it", async () => {
    const { call, scene } = agentSetUp();
    await call("update_objects", { changes: [{ id: "box", finish: "metal", roughness: 0.6 }] });
    expect(findNode(scene(), "box")!.material).toEqual({ color: "#4f8fe6", roughness: 0.6, metalness: 1 });
  });

  it("moves an object into a group without moving it in the scene", async () => {
    const { call, scene } = agentSetUp();
    await call("add_objects", { objects: [{ kind: "group", id: "stack", position: [5, 0, 5] }] });
    await call("update_objects", { changes: [{ id: "box", parent: "stack" }] });

    expect(findNode(scene(), "box")!.parent).toBe("stack");
    expect(findNode(scene(), "box")!.transform.position).toEqual([-5, 0.5, -5]);
    expect(worldPosition(scene(), "box")).toEqual([0, 0.5, 0]);

    await call("update_objects", { changes: [{ id: "box", parent: null }] });
    expect(findNode(scene(), "box")).toMatchObject({ parent: null, transform: { position: [0, 0.5, 0] } });
  });

  it("refuses fields that mean nothing for the object, and unknown ids, and changes nothing", async () => {
    const { call, scene } = agentSetUp();
    const before = scene();
    const results = await Promise.all([
      call("update_objects", { changes: [{ id: "box", name: "Crate" }, { id: "sun", finish: "glossy" }] }),
      call("update_objects", { changes: [{ id: "box", intensity: 3 }] }),
      call("update_objects", { changes: [{ id: "sun", shape: "cone" }] }),
      call("update_objects", { changes: [{ id: "ghost", name: "Boo" }] }),
      call("update_objects", { changes: [{ id: "box" }] }),
    ]);

    expect(results.map((result) => result.isError)).toEqual([true, true, true, true, true]);
    expect(results[0]?.content).toContain("changes[1] (sun): finish, roughness and metalness are for shapes, and this is a sun.");
    expect(results[3]?.content).toContain('There is no object with the id "ghost"');
    expect(results[4]?.content).toContain("Nothing to change");
    expect(scene()).toBe(before);
  });
});

describe("remove_objects and duplicate_objects", () => {
  it("removes objects with what is inside them", async () => {
    const { call, scene } = agentSetUp();
    await call("add_objects", { objects: [{ kind: "group", id: "g" }, { kind: "box", id: "inner", parent: "g" }] });
    const outcome = await call("remove_objects", { ids: ["g", "inner", "box"] });

    expect(outcome).toEqual({ content: "Removed 2 objects.", isError: false });
    expect(Object.keys(scene().nodes).sort()).toEqual(["ground", "sun"]);
  });

  it("refuses to remove anything if one id is wrong", async () => {
    const { call, scene } = agentSetUp();
    const outcome = await call("remove_objects", { ids: ["box", "ghost"] });
    expect(outcome.isError).toBe(true);
    expect(findNode(scene(), "box")).toBeDefined();
  });

  it("copies an object with what is inside it to a new place", async () => {
    const { editor, call, scene } = agentSetUp();
    await call("add_objects", { objects: [{ kind: "group", id: "tree", name: "Tree" }, { kind: "cone", parent: "tree", name: "Leaves", position: [0, 1, 0] }] });
    const outcome = await call("duplicate_objects", { copies: [{ id: "tree", position: [4, 0, 0] }, { id: "tree", position: [-4, 0, 0], name: "Far tree", scale: [2, 2, 2] }] });

    expect(outcome.isError).toBe(false);
    expect(scene().roots.map((id) => findNode(scene(), id)!.name)).toEqual(["Sun", "Ground", "Box", "Tree", "Far tree", "Tree 2"]);
    const copy = named(scene(), "Tree 2");
    expect(copy.transform.position).toEqual([4, 0, 0]);
    expect(findNode(scene(), copy.children[0]!)).toMatchObject({ name: "Leaves", transform: { position: [0, 1, 0] } });
    expect(editor.getState().selection).toHaveLength(2);
    expect(sceneProblems(scene())).toEqual([]);
  });
});

describe("set_scene and get_scene", () => {
  it("changes the background and the ambient light, keeping what it is not given", async () => {
    const { call, scene } = agentSetUp();
    const outcome = await call("set_scene", { background: "#FF9966", ambient_intensity: 0.4 });

    expect(scene().environment).toEqual({ background: "#ff9966", ambient: { color: "#ffffff", intensity: 0.4 } });
    expect(outcome.content).toBe('Scene "Untitled": background=#ff9966 ambient_color=#ffffff ambient_intensity=0.4');
    expect((await call("set_scene", {})).isError).toBe(true);
  });

  it("reads the whole scene, or one object and what is inside it", async () => {
    const { call } = agentSetUp();
    expect((await call("get_scene", {})).content).toContain('- box "Box" box pos=[0, 0.5, 0]');
    expect((await call("get_scene", { id: "box" })).content).toBe('- box "Box" box pos=[0, 0.5, 0] color=#4f8fe6 roughness=0.7 metalness=0');
    expect((await call("get_scene", { id: "ghost" })).isError).toBe(true);
  });
});

describe("look", () => {
  it("returns a picture for each view, framed on everything but the ground", async () => {
    const { view, call } = agentSetUp();
    const outcome = await call("look", { views: ["corner", "top"] });

    expect(view.captured).toEqual([{ views: ["corner", "top"], ids: ["box"] }]);
    expect(outcome.images).toEqual([
      { mediaType: "image/jpeg", data: "AAAA" },
      { mediaType: "image/jpeg", data: "AAAA" },
    ]);
    expect(outcome.content).toContain("2 pictures, in this order:\n1. corner: camera at [1, 2, 3] looking at [0, 0, 0]\n2. top:");
    expect(outcome.content).toContain("Framed on: box.");
  });

  it("frames what it is told to, and looks from the corner when no view is named", async () => {
    const { view, call } = agentSetUp();
    await call("look", { focus: ["ground"] });
    expect(view.captured).toEqual([{ views: ["corner"], ids: ["ground"] }]);
    expect((await call("look", { focus: ["ghost"] })).isError).toBe(true);
  });

  it("says so when there is no 3D view", async () => {
    const { call } = agentSetUp({ view: false });
    const outcome = await call("look", {});
    expect(outcome).toMatchObject({ isError: true, content: expect.stringContaining("get_scene") as string });
    expect(outcome.images).toBeUndefined();
  });
});

describe("ask_user", () => {
  const input = { question: "Which roof?", options: [{ label: "Flat" }, { label: "Pointed", description: "Like a classic house" }] };

  it("passes the question to the user and the answer back to the model", async () => {
    const asked: unknown[] = [];
    const { call } = agentSetUp({
      host: {
        ask: (question) => {
          asked.push(question);
          return Promise.resolve("Pointed");
        },
      },
    });

    expect(await call("ask_user", input)).toEqual({ content: 'The user answered: "Pointed"', isError: false });
    expect(asked).toEqual([{ question: "Which roof?", options: input.options, allowOther: true }]);
  });

  it("tells the model to decide for itself when nobody can be asked", async () => {
    const { call } = agentSetUp();
    expect((await call("ask_user", input)).content).toContain("nobody to ask");
  });

  it("stops waiting when the user stops the turn", async () => {
    const controller = new AbortController();
    const { call } = agentSetUp({ host: { ask: () => new Promise<string>(() => undefined) } });
    const pending = call("ask_user", input, controller.signal);
    controller.abort();
    expect((await pending).isError).toBe(true);
  });
});

describe("what the model is told", () => {
  it("describes every tool with a schema that plain JSON Schema readers accept", () => {
    const { editor } = agentSetUp();
    const specs = sceneTools(editor).map(toolSpec);
    expect(specs.map((spec) => spec.name)).toEqual(["get_scene", "add_objects", "update_objects", "remove_objects", "duplicate_objects", "set_scene", "create_model", "update_model", "get_model", "write_script", "get_script", "run_game", "look", "ask_user"]);
    const text = JSON.stringify(specs);
    // Keywords that some providers reject.
    for (const keyword of ["prefixItems", "$ref", "$defs"]) expect(text).not.toContain(keyword);
    for (const spec of specs) expect(spec.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
  });

  it("uses the words on the user's screen in the prompt, and gives the same prompt every time", () => {
    const prompt = systemPrompt(WORDS);
    expect(prompt).toContain('sun is "Sun", light is "Light", group is "Group"');
    expect(prompt).toContain("The finishes: Matte, Satin, Glossy, Metal.");
    expect(prompt).toContain("Roughness, Metallic");
    expect(systemPrompt(WORDS)).toBe(prompt);
    expect(systemPrompt({ ...WORDS, lights: { directional: "Sunshine", point: "Lamp" } })).toContain('sun is "Sunshine"');
  });
});
