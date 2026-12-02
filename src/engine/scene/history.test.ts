import { describe, expect, it } from "vitest";
import { CommandError, type Command } from "./commands";
import { makeNode, starterScene } from "./doc";
import { History, type Change } from "./history";

const moveBox = (x: number): Command => ({ type: "update_node", id: "box", patch: { transform: { position: [x, 0.5, 0] } } });
const rename = (name: string): Command => ({ type: "update_node", id: "box", patch: { name } });
const boxX = (history: History) => history.scene.nodes.box!.transform.position[0];

describe("History", () => {
  it("undoes and redoes", () => {
    const history = new History(starterScene());
    const start = history.scene;
    history.execute(moveBox(3));
    history.execute(rename("Crate"));
    expect(history.canUndo).toBe(true);
    expect(history.canRedo).toBe(false);

    expect(history.undo()?.label).toBe("Edit name");
    expect(history.scene.nodes.box!.name).toBe("Box");
    expect(boxX(history)).toBe(3);
    history.undo();
    expect(history.scene).toEqual(start);
    expect(history.undo()).toBeUndefined();

    history.redo();
    history.redo();
    expect(history.scene.nodes.box!.name).toBe("Crate");
    expect(boxX(history)).toBe(3);
    expect(history.redo()).toBeUndefined();
  });

  it("a new edit clears what could be redone", () => {
    const history = new History(starterScene());
    history.execute(moveBox(1));
    history.undo();
    history.execute(moveBox(2));
    expect(history.canRedo).toBe(false);
    expect(history.entries).toHaveLength(1);
  });

  it("does not record a command that changes nothing, and keeps redo", () => {
    const history = new History(starterScene());
    history.execute(moveBox(1));
    history.undo();
    history.execute(moveBox(0));
    expect(history.entries).toHaveLength(0);
    expect(history.canRedo).toBe(true);
  });

  it("leaves everything alone when a command fails", () => {
    const history = new History(starterScene());
    history.execute(moveBox(1));
    history.undo();
    const before = history.scene;
    expect(() => history.execute({ type: "remove_node", id: "nope" })).toThrow(CommandError);
    expect(history.scene).toBe(before);
    expect(history.canRedo).toBe(true);
  });

  it("merges commands with the same key into one undo step", () => {
    const history = new History(starterScene());
    for (const x of [1, 2, 3, 4]) history.execute(moveBox(x), { mergeKey: "drag-1", label: "Move Box" });
    expect(history.entries).toHaveLength(1);
    expect(history.entries[0]?.label).toBe("Move Box");
    history.undo();
    expect(boxX(history)).toBe(0);
    history.redo();
    expect(boxX(history)).toBe(4);
  });

  it("restores fields that only a later command in the merge changed", () => {
    const history = new History(starterScene());
    const drag = (x: number, turn: number): Command => ({
      type: "update_node",
      id: "box",
      patch: { transform: { position: [x, 0.5, 0], rotation: [0, turn, 0] } },
    });
    history.execute(drag(1, 0), { mergeKey: "g" });
    history.execute(drag(1, 45), { mergeKey: "g" });
    history.undo();
    expect(history.scene.nodes.box!.transform).toEqual(starterScene().nodes.box!.transform);
  });

  it("does not merge across keys, sources, different fields, or a seal", () => {
    const history = new History(starterScene());
    history.execute(moveBox(1), { mergeKey: "a" });
    history.execute(moveBox(2), { mergeKey: "b" });
    history.execute(moveBox(3), { mergeKey: "b", source: "agent" });
    history.execute(rename("Crate"), { mergeKey: "b", source: "agent" });
    history.execute(moveBox(4));
    history.execute(moveBox(5));
    expect(history.entries).toHaveLength(6);

    history.execute(moveBox(6), { mergeKey: "c" });
    history.seal();
    history.execute(moveBox(7), { mergeKey: "c" });
    expect(history.entries).toHaveLength(8);
  });

  it("does not merge into an entry that was undone and redone", () => {
    const history = new History(starterScene());
    history.execute(moveBox(1), { mergeKey: "a" });
    history.undo();
    history.redo();
    history.execute(moveBox(2), { mergeKey: "a" });
    expect(history.entries).toHaveLength(2);
  });

  it("merges batches that touch the same nodes", () => {
    const history = new History(starterScene());
    const both = (x: number): Command => ({
      type: "batch",
      commands: [moveBox(x), { type: "update_node", id: "ground", patch: { transform: { position: [x, 0, 0] } } }],
    });
    history.execute(both(1), { mergeKey: "g" });
    history.execute(both(2), { mergeKey: "g" });
    expect(history.entries).toHaveLength(1);
    history.undo();
    expect(history.scene).toEqual(starterScene());
  });

  it("drops the oldest entries beyond its limit", () => {
    const history = new History(starterScene(), 3);
    for (const x of [1, 2, 3, 4, 5]) history.execute(moveBox(x));
    expect(history.entries).toHaveLength(3);
    while (history.undo());
    expect(boxX(history)).toBe(2);
  });

  it("tells listeners what happened", () => {
    const history = new History(starterScene());
    const changes: Change[] = [];
    const stop = history.subscribe((change) => changes.push(change));
    const start = history.scene;

    history.execute({ type: "insert_nodes", nodes: [makeNode({ id: "n", name: "N" })], parent: null }, { source: "agent" });
    history.undo();
    history.redo();
    history.reset(start);
    stop();
    history.execute(moveBox(9));

    expect(changes.map((change) => change.kind)).toEqual(["do", "undo", "redo", "reset"]);
    expect(changes[0]).toMatchObject({ source: "agent", previous: start, command: { type: "insert_nodes" } });
    expect(changes[1]).toMatchObject({ source: "agent", scene: start, command: { type: "remove_node", id: "n" } });
    expect(changes[2]?.command).toMatchObject({ type: "insert_nodes" });
    expect(history.canUndo).toBe(true);
  });

  it("forgets its history on reset", () => {
    const history = new History(starterScene());
    history.execute(moveBox(1));
    history.execute(moveBox(2));
    history.undo();
    history.reset(starterScene());
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
  });
});
