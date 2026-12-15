// Runs a game in this process, under Node: for tests, the eval suite and the terminal. The
// editor never uses this file; there a game runs in the sandbox (see ../sandbox.ts).
//
// Scripts are compiled in a fresh set of globals with nothing of Node's in it. As with model
// programs, Node's `vm` is not a security boundary, and here a script that never ends is not
// stopped either. That is acceptable for scripts written by a model the user chose to run
// in their own terminal.

import vm from "node:vm";
import RAPIER from "@dimforge/rapier3d-compat";
import { Game, type Compile } from "./game";
import type { GameHost, ScriptChecker } from "./setup";

let ready: Promise<void> | undefined;

export const inlineHost: GameHost = async (setup) => {
  await (ready ??= RAPIER.init());
  // Made inside the new globals, so that the scripts' own `Function`, `Object` and `Math` are that set's and not ours.
  const compile = vm.runInContext("(code, names) => new Function(...names, code)", vm.createContext({})) as Compile;
  const game = new Game(RAPIER, setup, compile);
  return {
    frame: (dt, keys) => Promise.resolve(game.advance(dt, keys)),
    run: (seconds, strokes) => Promise.resolve(game.run(seconds, strokes)),
    stop: () => game.dispose(),
  };
};

/** Checks the syntax of a script under Node, by compiling it and never calling it. */
export const checkInline: ScriptChecker = (code) => {
  try {
    new vm.Script(`(function (self, game, input, props) {${code}\n})`);
    return Promise.resolve(undefined);
  } catch (error) {
    return Promise.resolve(error instanceof Error ? `${error.name}: ${error.message}.` : String(error));
  }
};
