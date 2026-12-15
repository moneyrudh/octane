// Runs eval cases: each gets a fresh editor with no browser behind it, the same session the
// chat panel uses, and the model it is given. There is no 3D view, so `look` tells the agent
// to check with get_scene instead; what is measured is whether the scene comes out right.

import type { Provider, SessionEvent, TurnStatus } from "../agent";
import { AgentSession } from "../editor/agent/session";
import { Editor } from "../editor/store";
import { AssetLibrary, MemoryAssetStorage } from "../engine/render/assets";
import { starterScene } from "../engine/scene/doc";
import type { EvalCase } from "./cases";

export interface CaseResult {
  readonly name: string;
  readonly passed: boolean;
  /** Why it failed. Empty when it passed. */
  readonly problems: readonly string[];
  readonly status: TurnStatus;
  /** Model calls made. */
  readonly rounds: number;
  readonly toolCalls: number;
  /** Tool calls that came back as errors, which the agent had to correct. */
  readonly toolErrors: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** How long the first model call took to start answering, and the whole turn, in milliseconds. */
  readonly firstTokenMs: number | null;
  readonly totalMs: number;
  /** What the agent said at the end. */
  readonly answer: string;
  readonly events: readonly SessionEvent[];
}

export async function runCase(evalCase: EvalCase, providers: Provider[]): Promise<CaseResult> {
  const editor = new Editor(starterScene(), new AssetLibrary(new MemoryAssetStorage()));
  evalCase.setup?.(editor);
  const before = editor.getState().scene;
  const session = new AgentSession(editor, { providers: () => providers });

  // Nobody is here to answer a question, so the first choice is taken, a moment later as a person would.
  let answered = 0;
  session.subscribe(() => {
    const question = session.getState().question;
    if (!question || question.id === answered) return;
    answered = question.id;
    queueMicrotask(() => session.answer(question.options[0]?.label ?? "You decide."));
  });

  const started = performance.now();
  const turn = await session.send(evalCase.prompt);
  const totalMs = Math.round(performance.now() - started);
  const events = session.getState().events;
  const status = turn?.status ?? "error";

  const problems = status === "done" ? evalCase.check({ before, scene: editor.getState().scene, events }) : [`the turn ended as "${status}": ${lastNotice(events)}`];
  const replies = events.filter((event) => event.type === "assistant_message");
  const results = events.filter((event) => event.type === "tool_result");
  return {
    name: evalCase.name,
    passed: problems.length === 0,
    problems,
    status,
    rounds: replies.length,
    toolCalls: results.length,
    toolErrors: results.filter((event) => event.isError).length,
    inputTokens: replies.reduce((sum, event) => sum + event.usage.inputTokens + event.usage.cacheReadTokens + event.usage.cacheWriteTokens, 0),
    outputTokens: replies.reduce((sum, event) => sum + event.usage.outputTokens, 0),
    firstTokenMs: replies[0]?.timing.firstTokenMs ?? null,
    totalMs,
    answer: replies.at(-1)?.blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("").trim() ?? "",
    events,
  };
}

function lastNotice(events: readonly SessionEvent[]): string {
  const notice = events.findLast((event) => event.type === "notice");
  return notice?.type === "notice" ? notice.message : "no reason was recorded";
}
