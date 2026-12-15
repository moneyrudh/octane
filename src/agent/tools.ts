// Tools: what one is, how the model is told about it, and how a call is checked and run.

import { z } from "zod";
import type { ImagePart, ToolCallBlock, ToolSpec } from "./types";

export interface ToolContext {
  /** Fires when the user interrupts. Long-running tools should stop when it does. */
  signal: AbortSignal;
}

/** What a tool hands back: short text for the model, or text with pictures for it to look at. */
export type ToolOutput = string | { text: string; images?: ImagePart[] };

export interface Tool<Schema extends z.ZodType = z.ZodType> {
  name: string;
  /** Written for the model: what the tool does and when to use it. */
  description: string;
  /** Use `z.strictObject` so unknown fields are rejected. */
  input: Schema;
  /**
   * True for tools that reach outside the scene (files, network, shell). The user is asked
   * before each call, and the call is refused if nobody can be asked.
   */
  needsApproval?: boolean;
  /** Returns short text for the model, with pictures if it took any. Throw an `Error` to report a failure. */
  run(input: z.infer<Schema>, context: ToolContext): Promise<ToolOutput> | ToolOutput;
}

/** Declares a tool. Exists so TypeScript infers the type of `input` in `run` from the schema. */
export function defineTool<Schema extends z.ZodType>(tool: Tool<Schema>): Tool<Schema> {
  return tool;
}

/**
 * A list of tools of different input types. `Tool<A>` is not assignable to `Tool<B>` because
 * `run` takes the input as a parameter, so mixed lists use this looser type.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = Tool<any>;

export function toolSpec(tool: AnyTool): ToolSpec {
  const schema = z.toJSONSchema(tool.input as z.ZodType) as Record<string, unknown>;
  delete schema["$schema"];
  return { name: tool.name, description: tool.description, inputSchema: schema };
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
  images?: ImagePart[];
}

export type ApproveFn = (call: ToolCallBlock, tool: AnyTool) => Promise<boolean>;

export interface ExecuteOptions {
  tools: ReadonlyMap<string, AnyTool>;
  signal: AbortSignal;
  approve?: ApproveFn;
}

export const CANCELLED_TEXT = "Cancelled by the user before this call finished.";

/**
 * Runs one tool call. Never throws: every problem comes back as an error outcome that tells
 * the model what went wrong, so it can correct itself on the next round.
 */
export async function executeToolCall(call: ToolCallBlock, options: ExecuteOptions): Promise<ToolOutcome> {
  const { tools, signal, approve } = options;
  if (signal.aborted) return failure(CANCELLED_TEXT);

  if (call.invalidJson !== undefined) {
    return failure("The arguments were not a complete JSON object. Send the call again with valid JSON.");
  }

  const tool = tools.get(call.name);
  if (!tool) {
    const names = [...tools.keys()].join(", ") || "none";
    return failure(`There is no tool named "${call.name}". Available tools: ${names}.`);
  }

  // The model's arguments are untrusted input. Check them against the schema before use.
  const schema = tool.input as z.ZodType;
  const parsed = schema.safeParse(call.input);
  if (!parsed.success) {
    return failure(`Invalid arguments for ${call.name}:\n${z.prettifyError(parsed.error)}`);
  }

  if (tool.needsApproval) {
    if (!approve) return failure(`${call.name} needs the user's approval, and there is no way to ask here.`);
    let approved: boolean | typeof ABORTED;
    try {
      approved = await untilAborted(approve(call, tool), signal);
    } catch {
      // If asking fails, the answer is no.
      approved = signal.aborted ? ABORTED : false;
    }
    if (approved === ABORTED) return failure(CANCELLED_TEXT);
    if (!approved) return failure("The user declined this action.");
  }

  try {
    const output = await untilAborted(Promise.resolve(tool.run(parsed.data, { signal })), signal);
    if (output === ABORTED) return failure(CANCELLED_TEXT);
    if (typeof output === "string") return { content: output, isError: false };
    return { content: output.text, isError: false, ...(output.images?.length && { images: output.images }) };
  } catch (error) {
    if (signal.aborted) return failure(CANCELLED_TEXT);
    return failure(error instanceof Error ? error.message : String(error));
  }
}

function failure(content: string): ToolOutcome {
  return { content, isError: true };
}

const ABORTED = Symbol("aborted");

/**
 * Waits for `promise`, but gives up as soon as `signal` fires. A tool that ignores the signal
 * keeps running in the background; we only stop waiting for it.
 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | typeof ABORTED> {
  if (signal.aborted) return Promise.resolve(ABORTED);
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(ABORTED);
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
