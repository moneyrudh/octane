// Runs model programs in the browser, where they can do no harm.
//
// A program is code the editor did not write: the agent wrote it, perhaps steered by text it
// read somewhere, and a project opened from someone else brings its programs with it. So it
// runs behind two walls:
//
// 1. A hidden frame with `sandbox="allow-scripts"`. The browser gives such a frame an origin
//    of its own, so the code in it cannot read this page, its storage (the project, the
//    conversation, the API key) or anything else the editor's origin can.
// 2. A content security policy inside the frame that allows no connections at all, so the
//    code cannot send anything anywhere or load more code. The worker inherits it.
//
// Inside the frame each run gets a fresh worker, so a program that never ends can be stopped
// without freezing the editor. All that comes back out is text: the steps the program
// recorded (see program.ts), which the editor checks before it builds anything from them.

import type { Runner } from "./builder";
import { MAX_STEPS, RUN_LIMIT_MS, STUB, TOO_SLOW } from "./program";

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
    reply = { ok: true, steps: __run(event.data.code, event.data.limit) };
  } catch (error) {
    reply = { ok: false, error: String(error instanceof Error ? error.message : error) };
  }
  postMessage(reply);
};`;

/**
 * The script of the frame: for each request, start a worker, wait for its answer or its time
 * to run out, and pass that on. In the worker's text `<` is written as an escape, so that
 * nothing in it can end the script tag early.
 */
const FRAME = `
const source = URL.createObjectURL(new Blob([${JSON.stringify(WORKER).replaceAll("<", "\\u003c")}], { type: "text/javascript" }));
addEventListener("message", (event) => {
  const port = event.ports[0];
  if (!port) return;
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
    worker.postMessage({ code: event.data.code, limit: ${MAX_STEPS} });
  } catch (error) {
    finish({ ok: false, error: "This browser cannot run model programs safely: " + String(error && error.message) });
  }
});
`;

const POLICY = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:";

const DOCUMENT = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${POLICY}"><script>${FRAME}</script>`;

/** A runner backed by one hidden frame, made the first time it is needed. */
export function sandboxRunner(): Runner {
  let ready: Promise<Window> | undefined;

  const frame = (): Promise<Window> =>
    (ready ??= new Promise((resolve, reject) => {
      const element = document.createElement("iframe");
      element.setAttribute("sandbox", "allow-scripts");
      element.setAttribute("aria-hidden", "true");
      element.tabIndex = -1;
      element.style.display = "none";
      element.srcdoc = DOCUMENT;
      element.addEventListener("load", () => (element.contentWindow ? resolve(element.contentWindow) : reject(new Error("The sandbox for model programs did not start."))), { once: true });
      document.body.append(element);
    }));

  return async (code) => {
    const target = await frame();
    const reply = await new Promise<Reply>((resolve) => {
      const channel = new MessageChannel();
      // The frame answers within the time limit. This is only for a frame that has stopped answering at all.
      const lost = setTimeout(() => resolve({ ok: false, error: "The sandbox for model programs did not answer." }), RUN_LIMIT_MS + 3000);
      channel.port1.onmessage = (event: MessageEvent<Reply>) => {
        clearTimeout(lost);
        channel.port1.close();
        resolve(event.data);
      };
      // The frame has no origin to name, so the message is addressed to whatever is in it: only ever the document above.
      target.postMessage({ code }, "*", [channel.port2]);
    });
    if (!reply.ok || typeof reply.steps !== "string") throw new Error(typeof reply.error === "string" ? reply.error : "The program failed.");
    return reply.steps;
  };
}
