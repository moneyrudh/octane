import { describe, expect, it } from "vitest";
import { findNode } from "../../engine/scene/doc";
import { AddPreview, finishedItems } from "./preview";
import { AgentSession } from "./session";
import { agentSetUp, call, scripted, text } from "./testing";

describe("reading a list that is still being written", () => {
  const whole = JSON.stringify({ objects: [{ kind: "box", name: "a } tricky \" name" }, { kind: "group", id: "g" }, { kind: "cone", parent: "g", position: [0, 1, 0] }] });

  it("gives the items that are complete, however far the text has got", () => {
    expect(finishedItems("", "objects")).toEqual([]);
    expect(finishedItems('{"obj', "objects")).toEqual([]);
    expect(finishedItems('{"objects":[{"kind":"box"', "objects")).toEqual([]);
    expect(finishedItems('{"objects":[{"kind":"box"},{"kind":"co', "objects")).toEqual([{ kind: "box" }]);
    expect(finishedItems(whole, "objects")).toHaveLength(3);
  });

  it("never gives more as the text grows than it will give at the end, and is not fooled by brackets in a name", () => {
    const final = finishedItems(whole, "objects");
    let most = 0;
    for (let length = 0; length <= whole.length; length++) {
      const items = finishedItems(whole.slice(0, length), "objects");
      expect(items).toEqual(final.slice(0, items.length));
      expect(items.length).toBeGreaterThanOrEqual(most);
      most = items.length;
    }
  });

  it("gives nothing for JSON that is not an object with that list first", () => {
    expect(finishedItems('{"ids":["a"]}', "objects")).toEqual([]);
    expect(finishedItems("[1, 2]", "objects")).toEqual([]);
  });
});

describe("previewing an add_objects call", () => {
  const feedAll = (preview: AddPreview, input: unknown) => preview.feed(JSON.stringify(input));

  it("shows each object once it is complete, without putting it in the document", () => {
    const { editor } = agentSetUp();
    const before = editor.getState().scene;
    const preview = new AddPreview(editor, "call-1");
    preview.feed('{"objects":[{"kind":"sphere","name":"Ball","position":[2,0.5,0]},{"kind":"co');

    const shown = editor.getState().preview!;
    expect(shown.tops).toHaveLength(1);
    expect(findNode(shown.scene, shown.tops[0]!)).toMatchObject({ name: "Ball", transform: { position: [2, 0.5, 0] } });
    expect(editor.getState().scene).toBe(before);
    expect(editor.history.entries).toHaveLength(0);
  });

  it("holds a group back until the next thing begins, so that it arrives whole", () => {
    const { editor } = agentSetUp();
    const preview = new AddPreview(editor, "call-1");
    const mailbox = [{ kind: "group", id: "mailbox", name: "Mailbox" }, { kind: "cylinder", parent: "mailbox" }, { kind: "box", parent: "mailbox" }];
    preview.feed(`{"objects":[${mailbox.map((part) => JSON.stringify(part)).join(",")}`);
    expect(editor.getState().preview).toBeUndefined();

    preview.feed(',{"kind":"cone","name":"Tree"}');
    const shown = editor.getState().preview!;
    expect(shown.tops.map((id) => findNode(shown.scene, id)!.name)).toEqual(["Mailbox", "Tree"]);
    expect(findNode(shown.scene, "mailbox")!.children).toHaveLength(2);
    expect(shown.ids).toHaveLength(4);
  });

  it("shows nothing more once an object is wrong: the call will fail when it lands", () => {
    const { editor } = agentSetUp();
    const preview = new AddPreview(editor, "call-1");
    feedAll(preview, { objects: [{ kind: "box" }, { kind: "banana" }, { kind: "cone" }] });
    expect(editor.getState().preview).toBeUndefined();
  });

  it("puts the very objects that were shown into the document when the call lands", async () => {
    const { editor, call: run } = agentSetUp();
    const objects = [{ kind: "sphere", name: "Ball" }, { kind: "cone", name: "Tree" }];
    feedAll(new AddPreview(editor, "call-1"), { objects });
    const shown = editor.getState().preview!.tops;

    await run("add_objects", { objects });
    const state = editor.getState();
    expect(state.preview).toBeUndefined();
    expect(shown.every((id) => findNode(state.scene, id))).toBe(true);
    // The view is told they were already on screen, so they are not played in a second time.
    expect(state.touch!.landed).toEqual(shown);
    expect(editor.history.entries).toHaveLength(1);
  });

  it("takes the previews away when the call fails, and adds nothing", async () => {
    const { editor, call: run } = agentSetUp();
    const before = editor.getState().scene;
    feedAll(new AddPreview(editor, "call-1"), { objects: [{ kind: "sphere" }, { kind: "cone" }] });
    expect(editor.getState().preview).toBeDefined();

    // The same two objects, then one that is wrong: all of it is refused.
    const outcome = await run("add_objects", { objects: [{ kind: "sphere" }, { kind: "cone" }, { kind: "model", asset: "missing" }] });
    expect(outcome.isError).toBe(true);
    expect(editor.getState().preview).toBeUndefined();
    expect(editor.getState().scene).toBe(before);
  });

  it("keeps a preview standing on the scene as the user changes it underneath", () => {
    const { editor } = agentSetUp();
    feedAll(new AddPreview(editor, "call-1"), { objects: [{ kind: "sphere", name: "Ball" }] });
    editor.updateNode("box", { name: "Crate" });
    const shown = editor.getState().preview!;
    expect(findNode(shown.scene, "box")!.name).toBe("Crate");
    expect(findNode(shown.scene, shown.tops[0]!)!.name).toBe("Ball");
  });
});

describe("previews during a turn", () => {
  it("shows objects while the call is being written, lands them as they were shown, and ends with nothing left over", async () => {
    const { editor } = agentSetUp();
    const seen: number[] = [];
    const model = scripted(
      [[call("a", "add_objects", { objects: [{ kind: "sphere", name: "Ball" }, { kind: "cone", name: "Tree" }, { kind: "box", name: "Crate" }] })], [text("Added three things.")]],
      { onPiece: () => seen.push(editor.getState().preview?.tops.length ?? 0) },
    );
    const session = new AgentSession(editor, { providers: () => [model.provider] });
    await session.send("add three things");

    // They arrived one by one, and never went backwards.
    expect(seen[0]).toBe(0);
    expect(new Set(seen)).toEqual(new Set([0, 1, 2, 3]));
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(editor.getState().preview).toBeUndefined();
    expect(editor.getState().scene.roots).toHaveLength(6);
    expect(editor.getState().touch!.landed).toHaveLength(3);
  });

  it("takes the previews away when the turn is stopped before the call lands", async () => {
    const { editor } = agentSetUp();
    const before = editor.getState().scene;
    const now: { session?: AgentSession } = {};
    const model = scripted([[call("a", "add_objects", { objects: [{ kind: "sphere" }, { kind: "cone" }] })]], {
      onPiece: () => {
        if (editor.getState().preview) now.session!.stop();
      },
    });
    now.session = new AgentSession(editor, { providers: () => [model.provider] });
    const result = await now.session.send("add things");

    expect(result?.status).toBe("cancelled");
    expect(editor.getState().preview).toBeUndefined();
    expect(editor.getState().scene).toBe(before);
    expect(editor.getState().busy).toBe(false);
  });
});
