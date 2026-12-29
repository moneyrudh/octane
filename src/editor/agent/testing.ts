// Helpers shared by the tests of the agent in the editor. Not part of the app.

import { BoxGeometry, Mesh, MeshStandardMaterial, type Object3D } from "three";
import { EMPTY_USAGE, type AssistantBlock, type ModelRequest, type ModelResponse, type Provider } from "../../agent";
import { executeToolCall, type ToolOutcome } from "../../agent/tools";
import { makeBuilder } from "../../engine/model/builder";
import { runInNode } from "../../engine/model/sandbox.node";
import { AssetLibrary, MemoryAssetStorage } from "../../engine/render/assets";
import type { Shot, ViewName } from "../../engine/render/shots";
import { starterScene, type Scene, type Vec3 } from "../../engine/scene/doc";
import { checkInline, inlineHost } from "../../engine/play/host.inline";
import { PlaySession } from "../play";
import { Editor, type ViewLink } from "../store";
import { sceneTools, type ToolHost } from "./tools";

/** Stands in for the glTF parser: any bytes become a box one unit across, centred on its origin. */
const fakeParse = (): Promise<Object3D> => Promise.resolve(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));

/** A 3D view that records what it was asked for and hands back a one-pixel picture for each view. */
export class FakeView implements ViewLink {
  revealed: (readonly string[])[] = [];
  captured: { views: readonly ViewName[]; ids: readonly string[] }[] = [];
  ground: Vec3 = [0, 0, 0];
  focus(): void {}
  reveal(ids: readonly string[]): void {
    this.revealed.push(ids);
  }
  groundPoint(): Vec3 {
    return this.ground;
  }
  capture(views: readonly ViewName[], ids: readonly string[] = []): Shot[] {
    this.captured.push({ views, ids });
    return views.map((view) => ({ view, mediaType: "image/jpeg", data: "AAAA", eye: [1, 2, 3], target: [0, 0, 0] }));
  }
  /** The games shown, and `null` for each time the scene was shown again. */
  games: ({ camera: string | undefined } | null)[] = [];
  showGame(game: { camera: string | undefined } | null): void {
    this.games.push(game && { camera: game.camera });
  }
  pose(): void {}
}

/** An editor with no browser behind it, and the agent's tools for it. */
export function agentSetUp(options: { scene?: Scene; view?: boolean; host?: ToolHost } = {}) {
  const editor = new Editor(options.scene ?? starterScene(), new AssetLibrary(new MemoryAssetStorage(), fakeParse, makeBuilder(runInNode)));
  const view = new FakeView();
  if (options.view !== false) editor.attachView(view);
  const play = new PlaySession(editor, inlineHost, checkInline);
  const tools = new Map(sceneTools(editor, { play, ...options.host }).map((tool) => [tool.name, tool]));
  /** Makes one tool call the way the loop does: the arguments are checked against the tool's schema first. */
  const call = (name: string, input: Record<string, unknown>, signal = new AbortController().signal): Promise<ToolOutcome> =>
    executeToolCall({ type: "tool_call", id: "call", name, input }, { tools, signal });
  return { editor, view, play, call, scene: () => editor.getState().scene };
}

/** One reply of a scripted model: its blocks, or a function, to hold the reply back until the test lets it go. */
export type Step = AssistantBlock[] | ((signal: AbortSignal) => Promise<AssistantBlock[]>);

/**
 * A stand-in for a model: it plays back a fixed list of replies, one per call, and remembers
 * what it was sent. No network is involved.
 */
export function scripted(steps: Step[], options: { onPiece?: () => void } = {}): { provider: Provider; requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  let calls = 0;
  const provider: Provider = {
    id: "fake",
    model: "model-a",
    async stream(request, onDelta, signal): Promise<ModelResponse> {
      requests.push(structuredClone(request));
      const step = steps[calls++];
      if (step === undefined) throw new Error("the model was called more times than the test scripted");
      const blocks = typeof step === "function" ? await step(signal) : step;
      for (const block of blocks) {
        if (block.type === "text") onDelta({ type: "text", text: block.text });
        if (block.type !== "tool_call") continue;
        onDelta({ type: "tool_call_started", id: block.id, name: block.name });
        // The arguments arrive a few characters at a time, as they do from a real model. `onPiece` lets a test look in between.
        const json = JSON.stringify(block.input);
        for (let at = 0; at < json.length; at += 9) {
          onDelta({ type: "tool_call_input", id: block.id, json: json.slice(at, at + 9) });
          options.onPiece?.();
        }
      }
      return { blocks, stopReason: blocks.some((block) => block.type === "tool_call") ? "tool_calls" : "end", usage: EMPTY_USAGE };
    },
  };
  return { provider, requests };
}

export const text = (value: string): AssistantBlock => ({ type: "text", text: value });
export const call = (id: string, name: string, input: Record<string, unknown> = {}): AssistantBlock => ({ type: "tool_call", id, name, input });
