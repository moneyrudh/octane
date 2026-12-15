// The sandbox: where the browser runs code the editor did not write, so that it can do no
// harm. That is model programs (see model/program.ts) and games with their scripts (see
// play/game.ts). The agent wrote them, perhaps steered by text it read somewhere, and a
// project opened from someone else brings its own. So they run behind two walls:
//
// 1. A hidden frame with `sandbox="allow-scripts"`. The browser gives such a frame an origin
//    of its own, so the code in it cannot read this page, its storage (the project, the
//    conversation, the API key) or anything else the editor's origin can.
// 2. A content security policy inside the frame that allows no connections at all, so the
//    code cannot send anything anywhere or load more code. The worker inherits it.
//
// Inside the frame the code runs in a worker, so code that never ends can be stopped without
// freezing the editor. A model program gets a fresh worker for each run, and all that comes
// back is text: the steps it recorded, which the editor checks before it builds anything
// from them. A game gets one worker for as long as it is played, and a port to the editor
// over which plain data passes: keys in, positions out.

import type { Runner } from "./model/builder";
import { MAX_STEPS, RUN_LIMIT_MS, STUB, TOO_SLOW } from "./model/program";
import type { GameReply, GameRequest } from "./play/worker";
import type { GameHost, GameLink, ScriptChecker } from "./play/setup";

interface Reply {
  readonly ok: boolean;
  readonly steps?: string;
  readonly error?: string;
}

/** The worker: it runs one program and posts back its steps, or what went wrong. */
const WORKER = `${STUB}
onmessage = (event) => {
  let reply;
  try {
    // A check only compiles the code, as a script would be compiled, and never calls it.
    if (event.data.check) new Function("self", "game", "input", "props", event.data.code);
    reply = { ok: true, steps: event.data.check ? "" : __run(event.data.code, event.data.limit) };
  } catch (error) {
    reply = { ok: false, error: String(error instanceof Error ? error.message : error) };
  }
  postMessage(reply);
};`;

/**
 * The script of the frame. For a model program: start a worker, wait for its answer or its
 * time to run out, and pass that on. For a game: start a worker from the text it is sent and
 * hand it the port, and end that worker when told to or when another game starts. In the
 * worker's text `<` is written as an escape, so that nothing in it can end the script tag early.
 */
const FRAME = `
const source = URL.createObjectURL(new Blob([${JSON.stringify(WORKER).replaceAll("<", "\\u003c")}], { type: "text/javascript" }));
let game;
const endGame = () => {
  if (game) game.terminate();
  game = undefined;
};
addEventListener("message", (event) => {
  if (event.data.endGame) return endGame();
  const port = event.ports[0];
  if (!port) return;
  if (typeof event.data.game === "string") {
    endGame();
    const text = URL.createObjectURL(new Blob([event.data.game], { type: "text/javascript" }));
    try {
      game = new Worker(text);
      game.postMessage(null, [port]);
    } catch (error) {
      port.postMessage({ id: 0, ok: false, error: "This browser cannot run games safely: " + String(error && error.message) });
    }
    URL.revokeObjectURL(text);
    return;
  }
  let worker;
  const finish = (reply) => {
    clearTimeout(timer);
    if (worker) worker.terminate();
    port.postMessage(reply);
  };
  const timer = setTimeout(() => finish({ ok: false, error: ${JSON.stringify(TOO_SLOW)} }), ${RUN_LIMIT_MS});
  try {
    worker = new Worker(source);
    worker.onmessage = (answer) => finish(answer.data);
    worker.onerror = (problem) => finish({ ok: false, error: problem.message || "The program could not be started." });
    worker.postMessage({ code: event.data.code, check: event.data.check === true, limit: ${MAX_STEPS} });
  } catch (error) {
    finish({ ok: false, error: "This browser cannot run model programs safely: " + String(error && error.message) });
  }
});
`;

/** No connections of any kind. `wasm-unsafe-eval` lets the physics engine, which is WebAssembly, be compiled; it reaches nothing. */
const POLICY = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; worker-src blob:";

const DOCUMENT = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${POLICY}"><script>${FRAME}</script>`;

let ready: Promise<Window> | undefined;

/** The one hidden frame, made the first time it is needed. */
function frame(): Promise<Window> {
  return (ready ??= new Promise((resolve, reject) => {
    const element = document.createElement("iframe");
    element.setAttribute("sandbox", "allow-scripts");
    element.setAttribute("aria-hidden", "true");
    element.tabIndex = -1;
    element.style.display = "none";
    element.srcdoc = DOCUMENT;
    element.addEventListener("load", () => (element.contentWindow ? resolve(element.contentWindow) : reject(new Error("The sandbox did not start."))), { once: true });
    document.body.append(element);
  }));
}

/** Runs model programs in the sandbox. */
export function sandboxRunner(): Runner {
  return (code) => runOnce(code, false);
}

/** Checks the syntax of game scripts in the sandbox, without running them. */
export function sandboxChecker(): ScriptChecker {
  return (code) =>
    runOnce(code, true).then(
      () => undefined,
      (error: unknown) => `${error instanceof Error ? error.message : String(error)}.`,
    );
}

/** Hands code to a fresh worker in the sandbox and resolves with what it posts back. */
async function runOnce(code: string, check: boolean): Promise<string> {
  const target = await frame();
  const reply = await new Promise<Reply>((resolve) => {
    const channel = new MessageChannel();
    // The frame answers within the time limit. This is only for a frame that has stopped answering at all.
    const lost = setTimeout(() => resolve({ ok: false, error: "The sandbox did not answer." }), RUN_LIMIT_MS + 3000);
    channel.port1.onmessage = (event: MessageEvent<Reply>) => {
      clearTimeout(lost);
      channel.port1.close();
      resolve(event.data);
    };
    // The frame has no origin to name, so the message is addressed to whatever is in it: only ever the document above.
    target.postMessage({ code, check }, "*", [channel.port2]);
  });
  if (!reply.ok || typeof reply.steps !== "string") throw new Error(typeof reply.error === "string" ? reply.error : "The program failed.");
  return reply.steps;
}

/** How long a game may take to answer one request before it is taken to be stuck, in milliseconds. */
const ANSWER_LIMIT_MS = 3000;
/** Starting takes longer: the physics engine has to be compiled first. */
const START_LIMIT_MS = 20_000;
const STUCK = "The game stopped answering and was ended. A script is probably stuck in a loop that never ends.";

/**
 * Runs games in the sandbox. One game runs at a time: starting another ends the one before.
 * @param runtime resolves with the text of the game's worker (see play/worker.ts)
 */
export function sandboxGameHost(runtime: () => Promise<string>): GameHost {
  return async (setup) => {
    const [target, source] = await Promise.all([frame(), runtime()]);
    const channel = new MessageChannel();
    const waiting = new Map<number, { resolve: (reply: GameReply & { ok: true }) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    let requests = 0;
    let over: Error | undefined;

    const end = (reason: Error) => {
      if (over) return;
      over = reason;
      target.postMessage({ endGame: true }, "*");
      channel.port1.close();
      for (const { reject, timer } of waiting.values()) {
        clearTimeout(timer);
        reject(reason);
      }
      waiting.clear();
    };
    channel.port1.onmessage = (event: MessageEvent<GameReply>) => {
      const reply = event.data;
      // The frame answers with id 0 if it could not start the worker at all.
      if (reply.id === 0 && !reply.ok) return end(new Error(reply.error));
      const request = waiting.get(reply.id);
      if (!request) return;
      waiting.delete(reply.id);
      clearTimeout(request.timer);
      if (reply.ok) request.resolve(reply);
      else request.reject(new Error(reply.error));
    };
    const ask = (request: DistributiveOmit<GameRequest, "id">, limit = ANSWER_LIMIT_MS): Promise<GameReply & { ok: true }> =>
      new Promise((resolve, reject) => {
        if (over) return reject(over);
        const id = ++requests;
        waiting.set(id, { resolve, reject, timer: setTimeout(() => end(new Error(STUCK)), limit) });
        channel.port1.postMessage({ ...request, id });
      });

    target.postMessage({ game: source }, "*", [channel.port2]);
    await ask({ type: "start", setup }, START_LIMIT_MS);
    const link: GameLink = {
      frame: async (dt, keys) => (await ask({ type: "frame", dt, keys })).frame!,
      // A run plays many seconds of the game in one go, so it is given longer to answer.
      run: async (seconds, strokes) => (await ask({ type: "run", seconds, strokes }, START_LIMIT_MS)).report!,
      stop: () => end(new Error("The game was stopped.")),
    };
    return link;
  };
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
