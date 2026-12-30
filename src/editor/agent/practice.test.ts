import { describe, expect, it } from "vitest";
import { allNodes, findNode } from "../../engine/scene/doc";
import { PRACTICE_IDEAS, practiceModel } from "./practice";
import { AgentSession } from "./session";
import { DEFAULT_SETTINGS, makeProvider } from "./settings";
import { agentSetUp } from "./testing";

function practise() {
  const { editor } = agentSetUp();
  const session = new AgentSession(editor, { providers: () => [practiceModel(0)] });
  const names = () => allNodes(editor.getState().scene).map((node) => node.name);
  const said = () => session.getState().events.flatMap((event) => (event.type === "assistant_message" ? event.blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])) : []));
  const failed = () => session.getState().events.flatMap((event) => (event.type === "tool_result" && event.isError ? [event.content] : []));
  return { editor, session, names, said, failed };
}

describe("the practice model", () => {
  it("is what the settings give for the practice provider, with no key", () => {
    expect(makeProvider({ ...DEFAULT_SETTINGS, provider: "practice" })?.id).toBe("practice");
  });

  it("explains itself when a message has none of its words", async () => {
    const { session, said, editor } = practise();
    const before = editor.getState().scene;
    expect(await session.send("hello")).toEqual({ status: "done", rounds: 1 });
    expect(said()[0]).toContain("This is the practice model");
    for (const idea of PRACTICE_IDEAS) expect(said()[0]).toContain(idea);
    expect(editor.getState().scene).toBe(before);
  });

  it("builds a street in one call, as one undo step", async () => {
    const { session, names, failed, editor } = practise();
    expect((await session.send("Build a street"))?.status).toBe("done");
    expect(failed()).toEqual([]);
    expect(names().filter((name) => name === "House")).toHaveLength(2);
    expect(names().filter((name) => name === "Mailbox")).toHaveLength(2);
    expect(editor.history.entries).toHaveLength(1);
    // Asking twice works: nothing it adds has a fixed id.
    await session.send("another street please");
    expect(failed()).toEqual([]);
    expect(names().filter((name) => name === "House")).toHaveLength(4);
  });

  it("plants a forest over five calls", async () => {
    const { session, names, failed, editor } = practise();
    expect(await session.send("Plant a forest, slowly")).toEqual({ status: "done", rounds: 6 });
    expect(failed()).toEqual([]);
    expect(names().filter((name) => name === "Tree")).toHaveLength(20);
    expect(editor.getState().lastTurn).toEqual({ steps: 5, finished: true });
  });

  it("makes a call that is refused, and adds nothing", async () => {
    const { session, failed, said, editor } = practise();
    const before = editor.getState().scene;
    await session.send("Make a call that fails");
    expect(failed()).toHaveLength(1);
    expect(said().at(-1)).toContain("That call was refused");
    expect(editor.getState().scene).toBe(before);
  });

  it("changes the selected object, or the first shape when nothing is selected", async () => {
    const { session, failed, editor } = practise();
    await session.send("Change the selected object");
    expect(failed()).toEqual([]);
    expect(findNode(editor.getState().scene, "box")).toMatchObject({ material: { color: "#ff8a3d" }, transform: { scale: [1.5, 1.5, 1.5], rotation: [0, 35, 0] } });
  });

  it("asks a question and adds what was picked", async () => {
    const { session, names, failed } = practise();
    const turn = session.send("Ask me a question");
    await expect.poll(() => session.getState().question?.question).toBe("What should I add?");
    session.answer("A mailbox");
    await turn;
    expect(failed()).toEqual([]);
    expect(names()).toContain("Mailbox");
  });

  it("stops when the turn is stopped while it is writing", async () => {
    const { editor } = agentSetUp();
    const session = new AgentSession(editor, { providers: () => [practiceModel(1)] });
    const turn = session.send("Build a street");
    await expect.poll(() => editor.getState().preview !== undefined || session.getState().streaming?.text !== "").toBe(true);
    session.stop();
    expect((await turn)?.status).toBe("cancelled");
    expect(editor.getState()).toMatchObject({ busy: false, preview: undefined });
  });
});
