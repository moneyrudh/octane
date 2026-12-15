// The game's side of the sandbox: the script of the worker a game runs in. It is bundled
// into one piece of text when the editor is built (see vite.config.ts) and handed to the
// sandbox, so nothing here may import from the editor or from Three.js.
//
// The editor talks to it through a port: one request, one answer.

import RAPIER from "@dimforge/rapier3d-compat";
import { Game } from "./game";
import type { Frame, GameSetup, Keys, KeyStroke, RunReport } from "./setup";

export type GameRequest =
  | { readonly id: number; readonly type: "start"; readonly setup: GameSetup }
  | { readonly id: number; readonly type: "frame"; readonly dt: number; readonly keys: Keys }
  | { readonly id: number; readonly type: "run"; readonly seconds: number; readonly strokes: readonly KeyStroke[] };

export type GameReply = { readonly id: number; readonly ok: true; readonly frame?: Frame; readonly report?: RunReport } | { readonly id: number; readonly ok: false; readonly error: string };

const ready = RAPIER.init();
let game: Game | undefined;

async function answer(request: GameRequest): Promise<GameReply> {
  try {
    if (request.type === "start") {
      await ready;
      game?.dispose();
      // Scripts are compiled here, inside the sandbox, which is the reason the sandbox exists.
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      game = new Game(RAPIER, request.setup, (code, names) => new Function(...names, code) as (...args: unknown[]) => unknown);
      return { id: request.id, ok: true };
    }
    if (!game) throw new Error("The game has not been started.");
    if (request.type === "frame") return { id: request.id, ok: true, frame: game.advance(request.dt, request.keys) };
    return { id: request.id, ok: true, report: game.run(request.seconds, request.strokes) };
  } catch (error) {
    return { id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// The sandbox's frame starts this worker and passes it the port that leads to the editor.
addEventListener(
  "message",
  (event: MessageEvent) => {
    const port = event.ports[0];
    if (!port) return;
    port.onmessage = (message: MessageEvent<GameRequest>) => void answer(message.data).then((reply) => port.postMessage(reply));
  },
  { once: true },
);
