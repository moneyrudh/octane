// When to send a failed model call again, and how long to wait first.

import { ProviderError } from "./types";

export interface RetryPolicy {
  /** Retries per model after the first attempt fails. */
  maxRetries: number;
  /** Wait before the first retry. It doubles on each retry after that. */
  baseDelayMs: number;
  /**
   * The longest we are willing to wait. If the provider asks for more than this,
   * we stop retrying this model and move to the next one in the chain.
   */
  maxDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxRetries: 2,
  baseDelayMs: 1_000,
  maxDelayMs: 20_000,
};

/**
 * Returns how long to wait before retry number `attempt` (0 for the first retry),
 * or `null` if this model should not be retried again.
 */
export function retryDelayMs(
  error: ProviderError,
  attempt: number,
  policy: RetryPolicy,
  random: () => number = Math.random,
): number | null {
  if (!error.retryable || attempt >= policy.maxRetries) return null;
  if (error.retryAfterMs !== undefined) {
    return error.retryAfterMs <= policy.maxDelayMs ? error.retryAfterMs : null;
  }
  // Exponential backoff with jitter: a random wait between half and all of the step,
  // so many clients that failed together do not all retry at the same moment.
  const step = Math.min(policy.baseDelayMs * 2 ** attempt, policy.maxDelayMs);
  return Math.round(step * (0.5 + random() / 2));
}

/** Turns anything a provider call threw into a `ProviderError`. */
export function toProviderError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new ProviderError(message, { kind: "bad_response", retryable: false });
}

/** Resolves after `ms`, or rejects straight away if `signal` fires first. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function abortError(): Error {
  return new DOMException("The operation was cancelled.", "AbortError");
}
