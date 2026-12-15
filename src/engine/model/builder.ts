// From a program's text to a model, in two steps: run the program where it can do no harm,
// which gives its steps back as text, then build those steps here.

import { buildProgram, ModelError, type BuiltModel } from "./build";
import { MAX_CODE } from "./program";

/**
 * Runs a model program and resolves with its recorded steps as JSON text. Rejects with an
 * `Error` whose message is for the program's author. The editor's runner is a sandbox (see
 * sandbox.ts); tests and the terminal use Node's (see sandbox.node.ts).
 */
export type Runner = (code: string) => Promise<string>;

/** Turns the text of a program into a model. Rejects with a `ModelError` that says what to fix. */
export type ModelBuilder = (code: string) => Promise<BuiltModel>;

export function makeBuilder(run: Runner): ModelBuilder {
  return async (code) => {
    if (code.length > MAX_CODE) throw new ModelError(`The program is ${code.length} characters long, and the most allowed is ${MAX_CODE}.`);
    let steps: string;
    try {
      steps = await run(code);
    } catch (error) {
      throw new ModelError(error instanceof Error ? error.message : String(error));
    }
    return buildProgram(steps);
  };
}
