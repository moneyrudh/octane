import { describe, expect, it } from "vitest";
import { EventLog, EMPTY_USAGE, type AssistantBlock } from "../../agent";
import { findNode } from "../../engine/scene/doc";
import { autosaveSession, openSession } from "../project";
import { AgentSession } from "./session";
import { agentSetUp, call, scripted, text, type Step } from "./testing";
import { threadItems } from "./thread";

function sessionWith(steps: Step[], log?: EventLog) {
  const { editor, view } = agentSetUp();
  const model = scripted(steps);
  const session = new AgentSession(editor, { providers: () => [model.provider], log });
  return { editor, view, session, ...model };
}

describe("a turn in the editor", () => {
  it("tells the model the scene and the selection, changes the scene with its tools, and leaves one undo step per call", async () => {
    const { editor, session, requests } = sessionWith([
      [call("a", "update_objects", { changes: [{ id: "box", color: "#e5484d" }] })],
      [text("The Box is red now.")],
    ]);
    editor.select(["box"]);
    const result = await session.send("  make it red ");

    expect(result).toEqual({ status: "done", rounds: 2 });
    expect(findNode(editor.getState().scene, "box")!.material!.color).toBe("#e5484d");
    expect(editor.getState().undoLabel).toBe("Edit Box");

    const first = requests[0]!;
    expect(first.system).toContain("You are the agent built into octane");
    expect(first.tools.map((tool) => tool.name)).toContain("add_objects");
    expect(first.messages).toHaveLength(1);
    expect(first.messages[0]).toMatchObject({ role: "user", text: expect.stringMatching(/^make it red\n\n<editor_state>[\s\S]*Selected by the user: box\n<\/editor_state>$/) as string });

    editor.undo();
    expect(findNode(editor.getState().scene, "box")!.material!.color).toBe("#4f8fe6");
  });

  it("tells the model what the user did by hand in the middle of its turn, with the next tool result", async () => {
    const now: { editor?: ReturnType<typeof sessionWith>["editor"] } = {};
    const { editor, session, requests } = sessionWith([
      [call("a", "update_objects", { changes: [{ id: "box", color: "#e5484d" }] })],
      // While the model is deciding what to do next, the user renames the ground.
      () => {
        now.editor!.updateNode("ground", { name: "Lawn" }, "Rename Ground");
        return Promise.resolve([call("b", "get_scene")]);
      },
      [text("Done.")],
    ]);
    now.editor = editor;
    await session.send("make the box red");

    const results = requests[2]!.messages.flatMap((message) => (message.role === "tool" ? message.results.map((result) => result.content) : []));
    expect(results[0]).not.toContain("While you were working");
    expect(results[1]).toMatch(/While you were working, the user: Rename Ground\. Their changes stand\.$/);
  });

  it("locks what the agent changed while its turn runs, and unlocks it when the turn ends however it ends", async () => {
    let lockedMidTurn: boolean | undefined;
    const now: { editor?: ReturnType<typeof sessionWith>["editor"] } = {};
    const { editor, session } = sessionWith([
      [call("a", "update_objects", { changes: [{ id: "box", color: "#e5484d" }] })],
      () => {
        lockedMidTurn = now.editor!.isLocked("box") && now.editor!.getState().busy;
        return Promise.reject(new Error("the connection dropped"));
      },
    ]);
    now.editor = editor;
    const result = await session.send("make the box red");

    expect(result?.status).toBe("error");
    expect(lockedMidTurn).toBe(true);
    expect(editor.getState()).toMatchObject({ busy: false, lastTurn: { steps: 1, finished: false } });
    expect(editor.isLocked("box")).toBe(false);
  });

  it("locks an object from the moment the agent reads it closely, and nothing when it reads the whole scene", async () => {
    const seen: string[][] = [];
    const now: { editor?: ReturnType<typeof sessionWith>["editor"] } = {};
    const look = () => {
      seen.push([...now.editor!.getState().locks]);
      return Promise.resolve([]);
    };
    const { editor, session } = sessionWith([
      [call("a", "get_scene")],
      async () => [...(await look()), call("b", "get_scene", { id: "box" })],
      async () => [...(await look()), text("Read it.")],
    ]);
    now.editor = editor;
    await session.send("look at the box");

    expect(seen).toEqual([[], ["box"]]);
    expect(editor.getState().locks.size).toBe(0);
  });

  it("tells the model about edits the user made by hand between turns", async () => {
    const { editor, session, requests } = sessionWith([[text("ok")], [text("ok")]]);
    await session.send("hello");
    editor.rename("box", "Crate");
    await session.send("what is it called?");

    const messages = requests[1]!.messages;
    expect(messages[0]).toMatchObject({ text: expect.stringContaining('- box "Box" box') as string });
    expect(messages[2]).toMatchObject({ text: expect.stringContaining('- box "Crate" box') as string });
  });

  it("shows what is being written while it streams, and only the log once it is done", async () => {
    let release: (blocks: AssistantBlock[]) => void = () => undefined;
    const { session } = sessionWith([() => new Promise((resolve) => (release = resolve))]);
    const seen: (string | undefined)[] = [];
    session.subscribe(() => seen.push(session.getState().streaming?.text));

    const done = session.send("hi");
    expect(session.getState()).toMatchObject({ running: true, streaming: { text: "", tool: undefined } });
    await Promise.resolve();
    release([text("Hello "), text("there.")]);
    await done;

    expect(seen).toContain("Hello ");
    expect(seen).toContain("Hello there.");
    expect(session.getState()).toMatchObject({ running: false, streaming: undefined });
    expect(threadItems(session.getState().events).map((item) => item.kind)).toEqual(["user", "agent"]);
  });

  it("does nothing with an empty message, or with a second message while a turn is running", async () => {
    let release: (blocks: AssistantBlock[]) => void = () => undefined;
    const { session, requests } = sessionWith([() => new Promise((resolve) => (release = resolve))]);
    expect(await session.send("   ")).toBeUndefined();

    const done = session.send("one");
    expect(await session.send("two")).toBeUndefined();
    await Promise.resolve();
    release([text("ok")]);
    await done;
    expect(requests).toHaveLength(1);
    expect(session.getState().events.filter((event) => event.type === "user_message")).toHaveLength(1);
  });

  it("says so, without calling anything, when no model is connected", async () => {
    const { editor } = agentSetUp();
    const session = new AgentSession(editor, { providers: () => [] });
    expect(await session.send("hi")).toEqual({ status: "error", rounds: 0 });
    expect(threadItems(session.getState().events).at(-1)).toMatchObject({ kind: "notice", tone: "error" });
  });
});

describe("stopping and asking", () => {
  it("stops a turn while the model is responding", async () => {
    const { session } = sessionWith([(signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError"))))]);
    const done = session.send("build a castle");
    await Promise.resolve();
    session.stop();

    expect(await done).toMatchObject({ status: "cancelled" });
    expect(session.getState().running).toBe(false);
    expect(threadItems(session.getState().events).at(-1)).toMatchObject({ kind: "notice", tone: "info", text: "Stopped." });
  });

  it("puts the agent's question to the user and hands the answer back", async () => {
    const ask = { question: "Which roof?", options: [{ label: "Flat" }, { label: "Pointed" }] };
    const { session, requests } = sessionWith([[call("q", "ask_user", ask)], [text("A pointed roof it is.")]]);
    const done = session.send("add a house");
    await until(() => session.getState().question !== undefined);

    expect(session.getState().question).toMatchObject({ question: "Which roof?", allowOther: true, options: ask.options });
    // While it waits, the question is shown with its choices and not as a line in the thread.
    expect(threadItems(session.getState().events, true).map((item) => item.kind)).toEqual(["user"]);
    session.answer("Pointed");
    await done;

    expect(session.getState().question).toBeUndefined();
    expect(requests[1]!.messages.at(-1)).toEqual({ role: "tool", results: [{ toolCallId: "q", content: 'The user answered: "Pointed"', isError: false }] });
    expect(threadItems(session.getState().events).slice(1)).toMatchObject([
      { kind: "question", question: "Which roof?", answer: "Pointed" },
      { kind: "agent", text: "A pointed roof it is." },
    ]);
  });

  it("takes the question away when the turn is stopped before it is answered", async () => {
    const { session } = sessionWith([[call("q", "ask_user", { question: "Which?", options: [{ label: "A" }, { label: "B" }] })]]);
    const done = session.send("go");
    await until(() => session.getState().question !== undefined);
    session.stop();

    expect(await done).toMatchObject({ status: "cancelled" });
    expect(session.getState().question).toBeUndefined();
    expect(threadItems(session.getState().events)[1]).toMatchObject({ kind: "question", answer: undefined });
  });
});

describe("what the panel shows", () => {
  it("joins the calls made in a row into one line, with the pictures taken", async () => {
    const { session } = sessionWith([
      [text("Building it."), call("a", "add_objects", { objects: [{ kind: "group", id: "tree" }, { kind: "cone", parent: "tree" }] })],
      [call("b", "look", { views: ["corner", "front"] }), call("c", "update_objects", { changes: [{ id: "ghost", name: "x" }] })],
      [text("Done.")],
    ]);
    await session.send("add a tree");

    expect(threadItems(session.getState().events)).toMatchObject([
      { kind: "user", text: "add a tree" },
      { kind: "agent", text: "Building it." },
      {
        kind: "steps",
        steps: [
          { label: "Added 2 objects", state: "done" },
          { label: "Looked from 2 sides", state: "done" },
          { label: "Changed 1 object", state: "failed" },
        ],
        pictures: [
          { mediaType: "image/jpeg", data: "AAAA" },
          { mediaType: "image/jpeg", data: "AAAA" },
        ],
      },
      { kind: "agent", text: "Done." },
    ]);
  });

  it("shows a call with no result as at work during a turn, and as cut short afterwards", () => {
    const log = new EventLog();
    log.append({ type: "user_message", text: "go" });
    log.append({ type: "assistant_message", provider: "p", model: "m", blocks: [call("a", "set_scene", {})], stopReason: "tool_calls", usage: EMPTY_USAGE, timing: { firstTokenMs: null, totalMs: 0 } });

    expect(threadItems(log.all(), true)[1]).toMatchObject({ steps: [{ label: "Changed the scene", state: "running" }] });
    expect(threadItems(log.all(), false)[1]).toMatchObject({ steps: [{ state: "failed" }] });
  });
});

describe("keeping the conversation", () => {
  class FakeStorage {
    lines: string | undefined;
    saves = 0;
    fail = false;
    loadSession(): Promise<string | undefined> {
      return this.fail ? Promise.reject(new Error("blocked")) : Promise.resolve(this.lines);
    }
    saveSession(lines: string): Promise<void> {
      this.saves++;
      this.lines = lines;
      return Promise.resolve();
    }
  }

  it("saves the conversation as it grows and opens it again on the next visit", async () => {
    const storage = new FakeStorage();
    const { session } = sessionWith([[text("hello")]]);
    const saving = autosaveSession(session, storage, 5);
    await session.send("hi");
    await saving.flush();
    expect(storage.saves).toBe(1);

    const { editor } = agentSetUp();
    const reopened = await openSession(editor, storage, { providers: () => [] });
    expect(threadItems(reopened.getState().events)).toMatchObject([
      { kind: "user", text: "hi" },
      { kind: "agent", text: "hello" },
    ]);
  });

  it("starts a new conversation when the saved one cannot be read or loaded", async () => {
    const { editor } = agentSetUp();
    const storage = new FakeStorage();
    storage.lines = "not an event log";
    expect((await openSession(editor, storage, { providers: () => [] })).getState().events).toEqual([]);
    storage.fail = true;
    expect((await openSession(editor, storage, { providers: () => [] })).getState().events).toEqual([]);
    expect((await openSession(editor, undefined, { providers: () => [] })).getState().events).toEqual([]);
  });

  it("starts over with a new chat, and saves that too", async () => {
    const storage = new FakeStorage();
    const { session, editor } = sessionWith([[call("a", "remove_objects", { ids: ["box"] })], [text("gone")]]);
    const saving = autosaveSession(session, storage, 5);
    await session.send("delete the box");
    session.reset();
    await saving.flush();

    expect(session.getState().events).toEqual([]);
    expect(storage.lines).toBe("");
    // The scene is the user's work, and a new chat leaves it alone.
    expect(findNode(editor.getState().scene, "box")).toBeUndefined();
  });
});

/** Waits for something that happens a few promise steps from now. */
async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 1));
  expect(condition()).toBe(true);
}
