// A stand-in for a model that costs nothing: it plays fixed turns, chosen by a word in the
// user's message, through the real loop and the real tools. It is for working on the editor
// (effects, previews, locks, the chat panel) without paying a provider for every try.
//
// It streams the way a real model does, a few characters at a time, so what the user sees
// is what they would see with one. It understands nothing: it looks for a word and replies
// with the turn written for it below. Offered in development builds only.

import { EMPTY_USAGE, type AssistantBlock, type ModelRequest, type ModelResponse, type Provider, type StreamDelta } from "../../agent";

/** What a turn can go by: the request so far, and what the user's message was sent with. */
interface Situation {
  /** How many times tools have answered since the user's message: 0 for the first reply. */
  readonly round: number;
  /** The scene as the user's message carried it. See describe.ts. */
  readonly state: string;
  /** The last answer from each tool call of the round before this one. */
  readonly results: readonly string[];
}

/** One practice turn: given how far it has got, what the model says or calls next. */
type Turn = (situation: Situation) => AssistantBlock[];

const text = (value: string): AssistantBlock => ({ type: "text", text: value });
let calls = 0;
const call = (name: string, input: Record<string, unknown>): AssistantBlock => ({ type: "tool_call", id: `practice_${++calls}`, name, input });

const house = (id: string, x: number, z: number, walls: string) => [
  { kind: "group", id, name: "House", position: [x, 0, z] },
  { kind: "box", parent: id, name: "Walls", position: [0, 0.6, 0], scale: [1.8, 1.2, 1.5], color: walls },
  { kind: "cone", parent: id, name: "Roof", position: [0, 1.65, 0], scale: [2.6, 0.9, 2.6], color: "#c4553f" },
  { kind: "box", parent: id, name: "Door", position: [0, 0.4, 0.76], scale: [0.4, 0.8, 0.04], color: "#7a5536" },
];
const tree = (id: string, x: number, z: number, size = 1) => [
  { kind: "group", id, name: "Tree", position: [x, 0, z], scale: [size, size, size] },
  { kind: "cylinder", parent: id, name: "Trunk", position: [0, 0.4, 0], scale: [0.25, 0.8, 0.25], color: "#7a5536" },
  { kind: "cone", parent: id, name: "Leaves", position: [0, 1.4, 0], scale: [1.2, 1.6, 1.2], color: "#3f9b5c" },
];
const mailbox = (id: string, x: number, z: number) => [
  { kind: "group", id, name: "Mailbox", position: [x, 0, z] },
  { kind: "cylinder", parent: id, name: "Post", position: [0, 0.4, 0], scale: [0.1, 0.8, 0.1], color: "#7a5536" },
  { kind: "box", parent: id, name: "Letterbox", position: [0, 0.92, 0], scale: [0.34, 0.24, 0.52], color: "#3d8bfd" },
];
/** Ids that are new each time, so a turn can be asked for twice in one scene. */
const fresh = (name: string) => `${name}-${Math.random().toString(36).slice(2, 7)}`;

/** The object a turn about "it" is about: what the user selected, or else the first shape in the scene. */
function subject(state: string): string | undefined {
  const selected = /^Selected by the user: (\S+?),?(?: |$)/m.exec(state)?.[1];
  if (selected && selected !== "nothing") return selected;
  return /^- (\S+) "[^"]*" (?:box|sphere|cylinder|cone|torus) /m.exec(state)?.[1];
}

const TURNS: { words: RegExp; idea: string; about: string; turn: Turn }[] = [
  {
    words: /street|village|house/i,
    idea: "Build a street",
    about: "adds two houses, mailboxes, trees and a rock in one call, then looks at them",
    turn: ({ round }) => {
      if (round === 0) {
        const objects = [...house(fresh("house"), -3, -2, "#e8dcc4"), ...mailbox(fresh("mailbox"), -1.4, -0.6), ...tree(fresh("tree"), -5, 0.5), ...house(fresh("house"), 2, -2.6, "#d9c7a8"), ...mailbox(fresh("mailbox"), 3.6, -1.2), ...tree(fresh("tree"), 4.6, 1, 1.3), { kind: "sphere", name: "Rock", position: [0.4, 0.25, 2.4], scale: [0.9, 0.5, 0.7], color: "#8b8f99" }];
        return [text("Building a little street: two houses, each with a mailbox, some trees and a rock."), call("add_objects", { objects })];
      }
      if (round === 1) return [call("look", { views: ["corner"] })];
      return [text("Added two Houses with Mailboxes, two Trees and a Rock. This was a practice turn: no model was called.")];
    },
  },
  {
    words: /forest|long|many/i,
    idea: "Plant a forest, slowly",
    about: "a long turn of five calls, for trying locks, Stop and Continue",
    turn: ({ round }) => {
      if (round >= 5) return [text("Planted twenty Trees in five rows. This was a practice turn: no model was called.")];
      const z = -6 + round * 1.8;
      return [...(round === 0 ? [text("Planting a forest, one row at a time.")] : []), call("add_objects", { objects: [-4.5, -1.5, 1.5, 4.5].flatMap((x, index) => tree(fresh("tree"), x + (round % 2) * 0.8, z, 0.8 + ((round + index) % 3) * 0.25)) })];
    },
  },
  {
    words: /fail|wrong|broken/i,
    idea: "Make a call that fails",
    about: "writes two good objects and one bad one, so the whole call is refused and its previews vanish",
    turn: ({ round, results }) => {
      if (round === 0) return [text("Adding three things, the last of which is wrong on purpose."), call("add_objects", { objects: [{ kind: "sphere", name: "Ball", position: [-1.5, 0.5, 2] }, { kind: "cone", name: "Cone", position: [0, 0.5, 2] }, { kind: "model", name: "Ghost", asset: "no-such-model" }] })];
      return [text(`That call was refused, so nothing was added. The editor said: ${(results[0] ?? "").split("\n")[0]}`)];
    },
  },
  {
    words: /change|move|paint|color|colour|bigger/i,
    idea: "Change the selected object",
    about: "reads the selected object (or the first shape), then moves, resizes and recolors it",
    turn: ({ round, state }) => {
      const id = subject(state);
      if (id === undefined) return [text("There is no shape in the scene to change. Add one, or select an object, and ask again.")];
      if (round === 0) return [text("Reading it first, then changing it."), call("get_scene", { id })];
      if (round === 1) return [call("update_objects", { changes: [{ id, color: "#ff8a3d", scale: [1.5, 1.5, 1.5] }] })];
      if (round === 2) return [call("update_objects", { changes: [{ id, rotation: [0, 35, 0] }] })];
      return [text("Made it orange, half as big again, and turned it a little. This was a practice turn: no model was called.")];
    },
  },
  {
    words: /ask|question|choose/i,
    idea: "Ask me a question",
    about: "asks which of three things to add, then adds the one you pick",
    turn: ({ round, results }) => {
      if (round === 0) return [call("ask_user", { question: "What should I add?", options: [{ label: "A tree" }, { label: "A mailbox" }, { label: "A rock" }], allow_other: false })];
      if (round === 1) {
        const answer = results[0] ?? "";
        const objects = /mailbox/i.test(answer) ? mailbox(fresh("mailbox"), 2, 2) : /rock/i.test(answer) ? [{ kind: "sphere", name: "Rock", position: [2, 0.25, 2], scale: [0.9, 0.5, 0.7], color: "#8b8f99" }] : tree(fresh("tree"), 2, 2);
        return [call("add_objects", { objects })];
      }
      return [text("Added it. This was a practice turn: no model was called.")];
    },
  },
];

/** What to offer as ideas in the chat panel while the practice model is chosen. */
export const PRACTICE_IDEAS: readonly string[] = TURNS.map((entry) => entry.idea);

const HELP = `This is the practice model. It calls no provider and understands nothing: it plays a fixed turn when your message has one of these words.\n${TURNS.map((entry) => `"${entry.idea}": ${entry.about}.`).join("\n")}`;

/** The reply to a request, as far as the conversation has got. */
export function practiceReply(request: ModelRequest): AssistantBlock[] {
  const asked = request.messages.findLastIndex((message) => message.role === "user");
  const message = request.messages[asked];
  if (message?.role !== "user") return [text(HELP)];
  const [said = "", state = ""] = message.text.split("\n\n<editor_state>");
  const after = request.messages.slice(asked + 1);
  const answers = after.findLast((each) => each.role === "tool");
  const entry = TURNS.find((each) => each.words.test(said));
  if (!entry) return [text(HELP)];
  // No more tools are allowed: wrap up instead of calling one.
  if (request.toolChoice === "none") return [text("Stopping here: this turn has used all its steps.")];
  return entry.turn({ round: after.filter((each) => each.role === "tool").length, state, results: answers?.role === "tool" ? answers.results.map((result) => result.content) : [] });
}

/**
 * The practice model as a provider. `pace` is the wait in milliseconds between the pieces it
 * streams; 0 answers at once, for tests.
 */
export function practiceModel(pace = 28): Provider {
  return {
    id: "practice",
    model: "practice",
    async stream(request, onDelta, signal): Promise<ModelResponse> {
      const blocks = practiceReply(request);
      const say = async (delta: StreamDelta) => {
        onDelta(delta);
        if (pace > 0) await pause(pace, signal);
        signal.throwIfAborted();
      };
      // A real model thinks for a moment before its first word.
      if (pace > 0) await pause(pace * 12, signal);
      for (const block of blocks) {
        if (block.type === "text") for (const piece of block.text.match(/[\s\S]{1,7}/g) ?? []) await say({ type: "text", text: piece });
        if (block.type !== "tool_call") continue;
        await say({ type: "tool_call_started", id: block.id, name: block.name });
        for (const piece of JSON.stringify(block.input).match(/[\s\S]{1,22}/g) ?? []) await say({ type: "tool_call_input", id: block.id, json: piece });
      }
      return { blocks, stopReason: blocks.some((block) => block.type === "tool_call") ? "tool_calls" : "end", usage: EMPTY_USAGE };
    },
  };
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason instanceof Error ? signal.reason : new Error("stopped"))), { once: true });
  });
}
