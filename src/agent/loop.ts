// The agent loop. One "turn" is everything that happens after a user message:
//
//   1. Build the model's view of the log and call the model.
//   2. If it asked for tools, run them and log the results.
//   3. Repeat until it answers without asking for a tool, or a limit is hit.
//
// Everything that happens is appended to the event log. Failures are logged as notices and
// reported in the return value; `runTurn` does not throw for anything that goes wrong at run time.

import { buildMessages, type ContextOptions } from "./context";
import type { EventLog } from "./events";
import { DEFAULT_RETRY_POLICY, retryDelayMs, sleep, toProviderError, type RetryPolicy } from "./retry";
import { executeToolCall, toolSpec, type AnyTool, type ApproveFn, type ToolOutcome } from "./tools";
import type { ModelRequest, ModelResponse, Provider, ProviderError, StreamDelta, ToolCallBlock } from "./types";

export interface Limits {
  /** Model calls allowed in one turn. The last one is made with tools switched off. */
  maxRounds: number;
  /** Tool calls allowed in one turn. Calls past the limit get an error result instead of running. */
  maxToolCalls: number;
}

export const DEFAULT_LIMITS: Limits = { maxRounds: 25, maxToolCalls: 100 };

export interface TurnOptions {
  log: EventLog;
  /** Models to use, in order of preference. The rest are fallbacks for when the first is unavailable. */
  providers: Provider[];
  tools: AnyTool[];
  system: string;
  userText: string;
  /** Sent to the model after the user's text, and logged with it. See `UserMessageEvent.context`. */
  userContext?: string;
  /** Abort this to interrupt the turn, whether the model is streaming or a tool is running. */
  signal?: AbortSignal;
  /** Receives streamed output as it arrives. */
  onDelta?: (delta: StreamDelta) => void;
  /** Asks the user whether a tool marked `needsApproval` may run. */
  approve?: ApproveFn;
  limits?: Partial<Limits>;
  retry?: Partial<RetryPolicy>;
  context?: ContextOptions;
  /** For tests: replace the wait between retries and the clock. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}

export type TurnStatus = "done" | "cancelled" | "refused" | "max_tokens" | "error";

export interface TurnResult {
  status: TurnStatus;
  /** How many model calls completed. */
  rounds: number;
}

export async function runTurn(options: TurnOptions): Promise<TurnResult> {
  const { log, providers, system, userText, onDelta, approve } = options;
  if (providers.length === 0) throw new Error("runTurn needs at least one provider.");

  const signal = options.signal ?? new AbortController().signal;
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const policy = { ...DEFAULT_RETRY_POLICY, ...options.retry };
  const now = options.now ?? (() => performance.now());
  const tools = new Map(options.tools.map((tool) => [tool.name, tool]));
  const toolSpecs = options.tools.map(toolSpec);

  log.append({ type: "user_message", text: userText, ...(options.userContext && { context: options.userContext }) });

  let providerIndex = 0;
  let toolCallsUsed = 0;
  let rounds = 0;

  const cancelled = (): TurnResult => {
    log.append({ type: "notice", code: "cancelled", message: "Stopped by the user." });
    return { status: "cancelled", rounds };
  };

  while (rounds < limits.maxRounds) {
    const lastRound = rounds === limits.maxRounds - 1;
    if (lastRound && limits.maxRounds > 1) {
      log.append({
        type: "notice",
        code: "budget",
        message: `Reached the limit of ${limits.maxRounds} model calls for one turn. Asking for a final answer.`,
      });
    }

    const request: ModelRequest = {
      system,
      messages: buildMessages(log.all(), options.context),
      tools: toolSpecs,
      toolChoice: lastRound ? "none" : "auto",
    };

    const call = await callModel({
      request,
      providers,
      startIndex: providerIndex,
      signal,
      onDelta,
      log,
      policy,
      sleep: options.sleep ?? sleep,
      now,
    });
    if (call.outcome === "cancelled") return cancelled();
    if (call.outcome === "failed") {
      log.append({ type: "notice", code: "error", message: call.error.message });
      return { status: "error", rounds };
    }

    rounds++;
    providerIndex = call.providerIndex; // stay on a fallback for the rest of this turn
    const { response, provider } = call;

    if (response.stopReason === "refusal") {
      // Whatever streamed before the refusal is incomplete, so it is not kept and no tools run.
      const reason = response.refusalCategory ? ` (${response.refusalCategory})` : "";
      log.append({
        type: "notice",
        code: "refusal",
        message: `${label(provider)} declined this request${reason}.`,
      });
      return { status: "refused", rounds };
    }

    log.append({
      type: "assistant_message",
      provider: provider.id,
      model: provider.model,
      blocks: response.blocks,
      stopReason: response.stopReason,
      usage: response.usage,
      timing: call.timing,
    });

    const toolCalls = response.blocks.filter((block) => block.type === "tool_call");

    if (response.stopReason === "max_tokens" && toolCalls.length === 0) {
      log.append({
        type: "notice",
        code: "max_tokens",
        message: "The response was cut off at the output limit.",
      });
      return { status: "max_tokens", rounds };
    }
    if (toolCalls.length === 0) return { status: "done", rounds };

    // Every tool call gets a result, including the ones we decide not to run.
    const refusal = whyNotRun(response, lastRound);
    await Promise.all(
      toolCalls.map(async (toolCall) => {
        const overBudget = toolCallsUsed >= limits.maxToolCalls;
        toolCallsUsed++;
        const started = now();
        const outcome: ToolOutcome =
          refusal !== null
            ? { content: refusal, isError: true }
            : overBudget
              ? { content: "The tool call limit for this turn is used up. Answer with what you have.", isError: true }
              : await executeToolCall(toolCall, { tools, signal, approve });
        logToolResult(log, toolCall, outcome, Math.round(now() - started));
      }),
    );
    if (signal.aborted) return cancelled();
  }

  // Only reached if the model asked for tools on the last round, where they were switched off.
  log.append({
    type: "notice",
    code: "budget",
    message: "Stopped: the model kept asking for tools after the limit for this turn.",
  });
  return { status: "error", rounds };
}

/** Returns the error to give every tool call in a response whose calls must not run, or null. */
function whyNotRun(response: ModelResponse, lastRound: boolean): string | null {
  if (response.stopReason === "max_tokens") {
    // The last call's arguments are probably incomplete, and the model did not finish
    // deciding what to do, so none of the calls are safe to run.
    return "Not run: the response was cut off at the output limit. Try again, with shorter arguments if they were long.";
  }
  if (lastRound) return "Not run: no more tool calls are allowed in this turn.";
  return null;
}

function logToolResult(log: EventLog, call: ToolCallBlock, outcome: ToolOutcome, durationMs: number): void {
  log.append({
    type: "tool_result",
    toolCallId: call.id,
    toolName: call.name,
    content: outcome.content,
    isError: outcome.isError,
    ...(outcome.images && { images: outcome.images }),
    durationMs,
  });
}

type ModelCall =
  | {
      outcome: "ok";
      response: ModelResponse;
      provider: Provider;
      providerIndex: number;
      timing: { firstTokenMs: number | null; totalMs: number };
    }
  | { outcome: "cancelled" }
  | { outcome: "failed"; error: ProviderError };

interface CallModelArgs {
  request: ModelRequest;
  providers: Provider[];
  startIndex: number;
  signal: AbortSignal;
  onDelta: ((delta: StreamDelta) => void) | undefined;
  log: EventLog;
  policy: RetryPolicy;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  now: () => number;
}

/**
 * Makes one model call, retrying and falling back as needed.
 *
 * A failed call produced nothing we keep, so trying again (on the same model or the next one
 * in the chain) always starts the response from scratch. Two models never share one response.
 */
async function callModel(args: CallModelArgs): Promise<ModelCall> {
  const { request, providers, signal, onDelta, log, policy, now } = args;

  for (let index = args.startIndex; index < providers.length; index++) {
    const provider = providers[index]!;
    let error: ProviderError;

    for (let attempt = 0; ; attempt++) {
      const started = now();
      const timing = { firstTokenMs: null as number | null, totalMs: 0 };
      try {
        const response = await provider.stream(
          request,
          (delta) => {
            timing.firstTokenMs ??= Math.round(now() - started);
            onDelta?.(delta);
          },
          signal,
        );
        timing.totalMs = Math.round(now() - started);
        return { outcome: "ok", response, provider, providerIndex: index, timing };
      } catch (thrown) {
        if (signal.aborted) return { outcome: "cancelled" };
        error = toProviderError(thrown);
        if (!error.retryable) return { outcome: "failed", error };

        const delayMs = retryDelayMs(error, attempt, policy);
        if (delayMs === null) break; // out of retries for this model

        // The UI drops any partial output it showed when it sees this notice.
        log.append({
          type: "notice",
          code: "retry",
          message: `${label(provider)} failed: ${error.message} Retrying in ${(delayMs / 1000).toFixed(1)}s.`,
        });
        try {
          await args.sleep(delayMs, signal);
        } catch {
          return { outcome: "cancelled" };
        }
      }
    }

    const next = providers[index + 1];
    if (!next) return { outcome: "failed", error };
    log.append({
      type: "notice",
      code: "model_switch",
      message: `${label(provider)} is unavailable: ${error.message} Switching to ${label(next)}.`,
    });
  }

  // Unreachable: the loop above always returns. This satisfies the type checker.
  throw new Error("callModel: no providers left");
}

function label(provider: Provider): string {
  return `${provider.id}:${provider.model}`;
}
