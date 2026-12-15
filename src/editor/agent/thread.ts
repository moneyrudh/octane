// Turns the session's event log into what the chat panel shows: the user's messages, the
// agent's replies, one short line for the work done between them, and the questions asked.
// The log holds every tool call in full; a person wants "Added 3 objects", not the arguments.

import type { ImagePart, SessionEvent, ToolCallBlock } from "../../agent";

export interface Step {
  /** What was done, in a few words. */
  readonly label: string;
  readonly state: "running" | "done" | "failed";
}

export type ThreadItem =
  | { readonly kind: "user"; readonly id: string; readonly text: string }
  | { readonly kind: "agent"; readonly id: string; readonly text: string }
  /** The tool calls made in a row, and the pictures the agent took while making them. */
  | { readonly kind: "steps"; readonly id: string; readonly steps: readonly Step[]; readonly pictures: readonly ImagePart[] }
  /** A question that was put to the user. `answer` is missing if the turn was stopped before they gave one. */
  | { readonly kind: "question"; readonly id: string; readonly question: string; readonly answer: string | undefined }
  | { readonly kind: "notice"; readonly id: string; readonly tone: "info" | "error"; readonly text: string };

type ToolResult = Extract<SessionEvent, { type: "tool_result" }>;

/** @param running whether a turn is in progress, which decides if a call with no result is still at work or was cut short. */
export function threadItems(events: readonly SessionEvent[], running = false): ThreadItem[] {
  const results = new Map<string, ToolResult>();
  for (const event of events) if (event.type === "tool_result") results.set(event.toolCallId, event);

  const items: ThreadItem[] = [];
  for (const event of events) {
    if (event.type === "user_message") {
      items.push({ kind: "user", id: event.id, text: event.text });
    } else if (event.type === "notice") {
      // A stop is something the user did, not something that went wrong.
      if (event.code === "cancelled") items.push({ kind: "notice", id: event.id, tone: "info", text: "Stopped." });
      else items.push({ kind: "notice", id: event.id, tone: event.code === "error" || event.code === "refusal" ? "error" : "info", text: event.message });
    } else if (event.type === "assistant_message") {
      const text = event.blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("").trim();
      if (text !== "") items.push({ kind: "agent", id: event.id, text });

      for (const block of event.blocks) {
        if (block.type !== "tool_call") continue;
        const result = results.get(block.id);
        if (block.name === "ask_user") {
          // While the question is waiting for its answer, the panel shows it with its choices instead.
          if (!result && running) continue;
          const question = typeof block.input["question"] === "string" ? block.input["question"] : "";
          items.push({ kind: "question", id: block.id, question, answer: result && !result.isError ? answerIn(result.content) : undefined });
          continue;
        }
        const step: Step = { label: stepLabel(block), state: result ? (result.isError ? "failed" : "done") : running ? "running" : "failed" };
        const pictures = result?.images ?? [];
        // Calls made one after another, with nothing said in between, read as one line.
        const last = items.at(-1);
        if (last?.kind === "steps") items[items.length - 1] = { ...last, steps: [...last.steps, step], pictures: [...last.pictures, ...pictures] };
        else items.push({ kind: "steps", id: block.id, steps: [step], pictures });
      }
    }
  }
  return items;
}

/** A tool call in a few words. The arguments come from the model, so nothing about their shape is taken for granted. */
function stepLabel(call: ToolCallBlock): string {
  const count = (key: string): number => {
    const list = call.input[key];
    return Array.isArray(list) ? list.length : 0;
  };
  const objects = (n: number) => (n === 1 ? "1 object" : `${n} objects`);
  switch (call.name) {
    case "add_objects":
      return `Added ${objects(count("objects"))}`;
    case "update_objects":
      return `Changed ${objects(count("changes"))}`;
    case "remove_objects":
      return `Removed ${objects(count("ids"))}`;
    case "duplicate_objects":
      return count("copies") === 1 ? "Made 1 copy" : `Made ${count("copies")} copies`;
    case "create_model":
      return "Built a model";
    case "update_model":
      return "Reworked a model";
    case "get_model":
      return "Read a model";
    case "write_script":
      return "Wrote a script";
    case "get_script":
      return "Read a script";
    case "run_game":
      return "Played the game";
    case "set_scene":
      return "Changed the scene";
    case "get_scene":
      return "Read the scene";
    case "look": {
      const views = Math.max(count("views"), 1);
      return views === 1 ? "Took a look" : `Looked from ${views} sides`;
    }
    default:
      return call.name;
  }
}

/** The answer inside an ask_user result, which reads `The user answered: "..."`. */
function answerIn(content: string): string | undefined {
  try {
    const answer: unknown = JSON.parse(content.slice(content.indexOf('"')));
    return typeof answer === "string" ? answer : undefined;
  } catch {
    return undefined;
  }
}
