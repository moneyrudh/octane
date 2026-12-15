// Runs model programs under Node, for tests, the eval suite and the terminal. The program
// gets a fresh set of globals with nothing of Node's in it and a time limit.
//
// Node's `vm` is not a security boundary: code that sets out to escape it can. That is
// acceptable here, where the programs come from a model the user chose to run in their own
// terminal. The editor never uses this file; see sandbox.ts.

import vm from "node:vm";
import type { Runner } from "./builder";
import { MAX_STEPS, RUN_LIMIT_MS, STUB, TOO_SLOW } from "./program";

export const runInNode: Runner = (code) => {
  try {
    const steps: unknown = vm.runInContext(`${STUB}\n__run(${JSON.stringify(code)}, ${MAX_STEPS})`, vm.createContext({}), { timeout: RUN_LIMIT_MS });
    return Promise.resolve(String(steps));
  } catch (error) {
    // An error thrown inside comes from the other set of globals, so `instanceof Error` is no use on it.
    const { code: reason, message } = error as { code?: unknown; message?: unknown };
    return Promise.reject(new Error(reason === "ERR_SCRIPT_EXECUTION_TIMEOUT" ? TOO_SLOW : typeof message === "string" ? message : "The program failed."));
  }
};
