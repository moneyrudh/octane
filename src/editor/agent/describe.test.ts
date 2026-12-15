import { describe, expect, it } from "vitest";
import { applyCommand } from "../../engine/scene/commands";
import { makeNode, starterScene } from "../../engine/scene/doc";
import { describeNode, describeNodes, describeScene, editorState } from "./describe";
import { agentSetUp } from "./testing";

describe("describing the scene for the model", () => {
  it("writes one line per object and leaves out what is at its default", () => {
    expect(describeScene(starterScene())).toBe(
      [
        'Scene "Untitled": background=#1b1d22 ambient_color=#ffffff ambient_intensity=0.9',
        "Objects:",
        '- sun "Sun" sun pos=[6, 10, 4] rot=[-55, 35, 0] color=#fff4e0 intensity=2.2 shadows=on',
        '- ground "Ground" plane pos=[0, 0, 0] scale=[24, 1, 24] color=#5f7a5a roughness=1 metalness=0',
        '- box "Box" box pos=[0, 0.5, 0] color=#4f8fe6 roughness=0.7 metalness=0',
      ].join("\n"),
    );
  });

  it("names a finish when the surface is exactly one, and marks hidden objects", () => {
    const node = makeNode({ id: "a", name: 'The "big" one', visible: false, mesh: { type: "primitive", shape: "cone" }, material: { color: "#112233", roughness: 0.3, metalness: 1 } });
    expect(describeNode(node)).toBe('a "The \\"big\\" one" cone pos=[0, 0, 0] color=#112233 finish=metal hidden');
  });

  it("indents what is inside a group, and can read one group alone", () => {
    let scene = starterScene();
    const group = makeNode({ id: "tree", name: "Tree", children: ["trunk"] });
    const trunk = makeNode({ id: "trunk", name: "Trunk", parent: "tree", mesh: { type: "primitive", shape: "cylinder" } });
    scene = applyCommand(scene, { type: "insert_nodes", nodes: [group, trunk], parent: null }).scene;

    expect(describeNodes(scene).split("\n").slice(-2)).toEqual(['- tree "Tree" group pos=[0, 0, 0]', '  - trunk "Trunk" cylinder pos=[0, 0, 0]']);
    expect(describeNodes(scene, "trunk")).toBe('- trunk "Trunk" cylinder pos=[0, 0, 0]');
  });

  it("tells the model what the user has selected", () => {
    const { editor } = agentSetUp();
    expect(editorState(editor)).toContain("Selected by the user: nothing");
    editor.select(["box", "ground"]);
    const state = editorState(editor);
    expect(state.startsWith("<editor_state>\nScene ")).toBe(true);
    expect(state.endsWith("Selected by the user: box, ground\n</editor_state>")).toBe(true);
  });
});
