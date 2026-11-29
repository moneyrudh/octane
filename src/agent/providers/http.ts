// The one place that talks to the network: POST a JSON body, read back a stream of events.
// Shared by every adapter, so timeouts, cancellation and error reporting work the same way.

import { abortError } from "../retry";
import { ProviderError, type ProviderErrorKind } from "../types";
import { SSEDecoder, type SSEEvent } from "./sse";

export type FetchFn = typeof fetch;

export interface StreamRequest {
  /** Used in error messages, e.g. "anthropic". */
  provider: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal;
  /** Give up if nothing arrives for this long. Applies to the first byte and to gaps mid-stream. */
  idleTimeoutMs: number;
  fetch?: FetchFn;
}

/**
 * Sends the request and yields each event of the response as it arrives.
 *
 * `async function*` makes an async generator: the caller loops over it with `for await`, and
 * the code here runs only as far as the next `yield` each time the caller asks for an event.
 */
export async function* streamSSE(request: StreamRequest): AsyncGenerator<SSEEvent> {
  const { provider, signal } = request;
  const fetchFn = request.fetch ?? fetch;

  // Our own controller, so the request stops for either reason: the user's signal or the idle timer.
  const controller = new AbortController();
  const onUserAbort = () => controller.abort();
  signal.addEventListener("abort", onUserAbort, { once: true });
  if (signal.aborted) controller.abort();

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const restartTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, request.idleTimeoutMs);
  };

  try {
    restartTimer();
    const response = await fetchFn(request.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...request.headers },
      body: JSON.stringify(request.body),
      signal: controller.signal,
    });
    if (!response.ok) throw await errorFromResponse(provider, response);
    if (!response.body) {
      throw new ProviderError(`${provider} sent an empty response.`, { kind: "bad_response", retryable: true });
    }

    const reader = response.body.getReader();
    const text = new TextDecoder();
    const decoder = new SSEDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        restartTimer();
        // `stream: true` keeps a character that is split across two chunks until it is whole.
        yield* decoder.push(text.decode(value, { stream: true }));
      }
    } finally {
      // Runs when the stream ends, fails, or the caller stops reading early.
      void reader.cancel().catch(() => undefined);
    }
  } catch (error) {
    // Work out why we stopped. The user's cancel wins over everything else.
    if (signal.aborted) throw abortError();
    if (timedOut) {
      const seconds = Math.round(request.idleTimeoutMs / 1000);
      throw new ProviderError(`${provider} sent nothing for ${seconds}s.`, { kind: "timeout", retryable: true });
    }
    if (error instanceof ProviderError) throw error;
    // Node's fetch says only "fetch failed" and puts the reason (e.g. ECONNREFUSED) in `cause`.
    const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : "";
    const detail = (error instanceof Error ? error.message : String(error)) + cause;
    throw new ProviderError(`Could not reach ${provider}: ${withFullStop(detail)}`, { kind: "network", retryable: true });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onUserAbort);
  }
}

/** Builds the error for a non-2xx response. Only the provider's own message is included. */
async function errorFromResponse(provider: string, response: Response): Promise<ProviderError> {
  const bodyText = await response.text().catch(() => "");
  const { message, code } = readErrorBody(bodyText);
  const status = response.status;

  let kind: ProviderErrorKind;
  let retryable: boolean;
  if (status === 401 || status === 403) [kind, retryable] = ["auth", false];
  else if (status === 429) [kind, retryable] = ["rate_limit", true];
  else if (status === 529) [kind, retryable] = ["overloaded", true];
  else if (status === 408) [kind, retryable] = ["timeout", true];
  else if (status >= 500) [kind, retryable] = ["server", true];
  else [kind, retryable] = ["invalid_request", false];

  // OpenAI uses 429 for "you are out of credit" too, and waiting will not fix that.
  if (code === "insufficient_quota") retryable = false;

  return new ProviderError(`${provider} returned ${status}: ${withFullStop(message)}`, {
    kind,
    retryable,
    status,
    retryAfterMs: parseRetryAfter(response.headers.get("retry-after")),
  });
}

/** Anthropic and OpenAI-style APIs both answer errors with `{"error": {"message": ..., ...}}`. */
function readErrorBody(bodyText: string): { message: string; code?: string } {
  try {
    const body = JSON.parse(bodyText) as { error?: { message?: unknown; code?: unknown; type?: unknown } | string };
    const error = body.error;
    if (typeof error === "string") return { message: error };
    if (error && typeof error.message === "string") {
      const code = typeof error.code === "string" ? error.code : typeof error.type === "string" ? error.type : undefined;
      return { message: error.message, code };
    }
  } catch {
    // Not JSON. Fall through and show the start of the raw text.
  }
  return { message: bodyText.trim().slice(0, 300) || "no details given" };
}

/** `retry-after` is either a number of seconds or a date. */
export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

export function withFullStop(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}
