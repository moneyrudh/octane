// The internal message format. Everything outside `providers/` speaks only these types;
// each provider adapter translates them to and from its own wire format.

/** Which provider and model produced a block. */
export interface Origin {
  provider: string;
  model: string;
}

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ToolCallBlock {
  type: "tool_call";
  id: string;
  name: string;
  input: Record<string, unknown>;
  /**
   * Set when the model's arguments were not a valid JSON object. Holds the raw text,
   * and `input` is `{}`. The loop answers such a call with an error instead of running it.
   */
  invalidJson?: string;
}

/**
 * The model's reasoning. `text` is for display and may be empty. `raw` is the provider's
 * own block (for Anthropic: a thinking block with its signature). It must be sent back
 * unchanged, and only to the model that produced it, so adapters check `origin`.
 */
export interface ReasoningBlock {
  type: "reasoning";
  text: string;
  origin: Origin;
  raw?: unknown;
}

export type AssistantBlock = TextBlock | ToolCallBlock | ReasoningBlock;

/** A picture for the model to look at, such as a screenshot a tool took. */
export interface ImagePart {
  mediaType: "image/png" | "image/jpeg";
  /** The file's bytes in base64, with no `data:` prefix. */
  data: string;
}

export interface ToolResult {
  toolCallId: string;
  content: string;
  isError: boolean;
  /** Pictures that go with the text. Left out when there are none. */
  images?: ImagePart[];
}

export type Message =
  | { role: "user"; text: string }
  | { role: "assistant"; blocks: AssistantBlock[] }
  /** All results for one assistant message, in the order the calls were made. */
  | { role: "tool"; results: ToolResult[] };

/** What the model is told about a tool. `inputSchema` is JSON Schema. */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export type StopReason = "end" | "tool_calls" | "max_tokens" | "refusal";

export interface Usage {
  /** Input tokens that were not served from the cache. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ModelRequest {
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  /** "none" forbids tool calls, which forces a final answer. */
  toolChoice: "auto" | "none";
}

export interface ModelResponse {
  blocks: AssistantBlock[];
  stopReason: StopReason;
  usage: Usage;
  /** Why the provider declined, when `stopReason` is "refusal" and it said why. */
  refusalCategory?: string;
}

/** Live output while a response streams. Deltas are shown to the user but never logged. */
export type StreamDelta =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool_call_started"; id: string; name: string }
  /** More of a tool call's arguments: the next piece of their JSON text. The pieces of one call, in order, make up the whole. */
  | { type: "tool_call_input"; id: string; json: string };

export interface Provider {
  /** Short provider name, e.g. "anthropic" or "deepseek". */
  readonly id: string;
  readonly model: string;
  /**
   * Makes one model call and resolves with the complete response.
   * Rejects with a `ProviderError`, or with the abort reason if `signal` fires.
   */
  stream(
    request: ModelRequest,
    onDelta: (delta: StreamDelta) => void,
    signal: AbortSignal,
  ): Promise<ModelResponse>;
}

export type ProviderErrorKind =
  | "rate_limit"
  | "overloaded"
  | "server"
  | "timeout"
  | "network"
  | "auth"
  | "invalid_request"
  | "bad_response";

export interface ProviderErrorInfo {
  kind: ProviderErrorKind;
  /** True when the same request may succeed if sent again. */
  retryable: boolean;
  status?: number;
  /** How long the provider asked us to wait, from its `retry-after` header. */
  retryAfterMs?: number;
}

/** Every failure of a model call is reported as one of these. Messages never contain keys. */
export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(message: string, info: ProviderErrorInfo) {
    super(message);
    this.name = "ProviderError";
    this.kind = info.kind;
    this.retryable = info.retryable;
    this.status = info.status;
    this.retryAfterMs = info.retryAfterMs;
  }
}

export const EMPTY_USAGE: Usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};
