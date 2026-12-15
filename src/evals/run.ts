// Runs eval cases: each gets a fresh editor with no browser behind it, the same session the
// chat panel uses, and the model it is given. There is no 3D view, so the agent gets no
// pictures: `look` tells it to check with get_scene instead, and a model it builds comes
// back with its measurements only. What is measured is whether the scene comes out right,
// and for a game, whether it plays right: the check plays it, pressing keys.

import type { Provider, SessionEvent, TurnStatus } from "../agent";
import { AgentSession } from "../editor/agent/session";
import { PlaySession } from "../editor/play";
import { Editor } from "../editor/store";
import type { BuiltModel } from "../engine/model/build";
import { makeBuilder } from "../engine/model/builder";
import { runInNode } from "../engine/model/sandbox.node";
import { checkInline, inlineHost } from "../engine/play/host.inline";
import type { KeyStroke } from "../engine/play/setup";
import { AssetLibrary, MemoryAssetStorage } from "../engine/render/assets";
import { starterScene, type Scene } from "../engine/scene/doc";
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
  const editor = new Editor(starterScene(), new AssetLibrary(new MemoryAssetStorage(), undefined, makeBuilder(runInNode)));
  await evalCase.setup?.(editor);
  const before = editor.getState().scene;
  const play = new PlaySession(editor, inlineHost, checkInline);
  const session = new AgentSession(editor, { providers: () => providers, play });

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

  const scene = editor.getState().scene;
  const outcome = { before, scene, events, models: await builtModels(editor, [before, scene]), play: (seconds: number, strokes: readonly KeyStroke[] = []) => play.test(seconds, strokes).then((run) => run.report) };
  const problems = status === "done" ? await evalCase.check(outcome) : [`the turn ended as "${status}": ${lastNotice(events)}`];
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

/** The model each program in these scenes builds, by program, so that a check can measure the mesh itself. */
async function builtModels(editor: Editor, scenes: readonly Scene[]): Promise<Map<string, BuiltModel>> {
  const models = new Map<string, BuiltModel>();
  for (const asset of scenes.flatMap((scene) => Object.values(scene.assets))) {
    if (asset.type !== "code" || models.has(asset.code)) continue;
    // A program in the scene was built once already, so this does not fail; if it somehow does, the check sees no model.
    await editor.library.build(asset.code).then((model) => models.set(asset.code, model), () => undefined);
  }
  return models;
}

function lastNotice(events: readonly SessionEvent[]): string {
  const notice = events.findLast((event) => event.type === "notice");
  return notice?.type === "notice" ? notice.message : "no reason was recorded";
}
