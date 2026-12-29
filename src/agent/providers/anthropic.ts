// Adapter for the Anthropic Messages API, written against the raw HTTP interface.
// It turns our internal messages into Anthropic's wire format and assembles the streamed
// reply back into internal blocks.

import {
  EMPTY_USAGE,
  ProviderError,
  type AssistantBlock,
  type Message,
  type ModelRequest,
  type ModelResponse,
  type Provider,
  type StopReason,
  type StreamDelta,
} from "../types";
import { streamSSE, withFullStop, type FetchFn } from "./http";
import { parseToolInput } from "./json";

export interface AnthropicConfig {
  apiKey: string;
  model: string;
  /** Upper limit on one response, including thinking. */
  maxTokens?: number;
  /** How hard the model thinks. Left out by default, which uses the model's own default. */
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  /**
   * Adaptive thinking, with a summary we can show. Turn off only for models that do not
   * support it; current models reject requests that try to disable thinking.
   */
  thinking?: boolean;
  /** Stream tool arguments as they are written instead of after they are complete. */
  eagerToolInput?: boolean;
  baseUrl?: string;
  idleTimeoutMs?: number;
  /** For tests. */
  fetch?: FetchFn;
}

const PROVIDER_ID = "anthropic";
const DEFAULT_BASE_URL = "https://api.anthropic.com";
const DEFAULT_MAX_TOKENS = 32_000;
const DEFAULT_IDLE_TIMEOUT_MS = 90_000;

export function anthropic(config: AnthropicConfig): Provider {
  return {
    id: PROVIDER_ID,
    model: config.model,

    async stream(request, onDelta, signal) {
      const events = streamSSE({
        provider: PROVIDER_ID,
        url: `${config.baseUrl ?? DEFAULT_BASE_URL}/v1/messages`,
        headers: {
          "x-api-key": config.apiKey,
          "anthropic-version": "2023-06-01",
          // The agent runs in the page with the user's own key. Without this header the API
          // refuses requests that come from a browser.
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: buildBody(config, request),
        signal,
        idleTimeoutMs: config.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
        fetch: config.fetch,
      });

      const assembler = new ResponseAssembler(config.model, onDelta);
      for await (const event of events) {
        let payload: WireEvent;
        try {
          payload = JSON.parse(event.data) as WireEvent;
        } catch {
          throw new ProviderError("anthropic sent an event that is not valid JSON.", {
            kind: "bad_response",
            retryable: true,
          });
        }
        assembler.handle(payload);
      }
      return assembler.finish();
    },
  };
}

// ---------------------------------------------------------------------------
// Request: internal format -> Anthropic wire format
// ---------------------------------------------------------------------------

// One of:
//   { type: "text", text }
//   { type: "tool_use", id, name, input }
//   { type: "tool_result", tool_use_id, content, is_error? }, where content is text, or a
//     list of text and image blocks when the tool returned pictures
//   a thinking block, exactly as the API gave it to us
// Any of them may also carry `cache_control`.
type WireContent = Record<string, unknown>;

interface WireMessage {
  role: "user" | "assistant";
  content: WireContent[];
}

/** Exported for tests. */
export function buildBody(config: AnthropicConfig, request: ModelRequest): Record<string, unknown> {
  const messages = request.messages
    .map((message) => toWireMessage(message, config.model))
    .filter((message) => message.content.length > 0);

  // Prompt caching. The API caches everything up to a marked block, in the order
  // tools -> system -> messages. One mark on the system prompt covers the part that never
  // changes; one on the newest block lets the next call reuse the whole conversation so far.
  const lastMessage = messages.at(-1);
  const lastBlock = lastMessage?.role === "user" ? lastMessage.content.at(-1) : undefined;
  if (lastBlock) lastBlock["cache_control"] = { type: "ephemeral" };

  const body: Record<string, unknown> = {
    model: config.model,
    max_tokens: config.maxTokens ?? DEFAULT_MAX_TOKENS,
    stream: true,
    messages,
  };
  if (request.system !== "") {
    body["system"] = [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }];
  }
  if (request.tools.length > 0) {
    body["tools"] = request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
      // The API then no longer checks the arguments for us. tools.ts validates every call.
      ...(config.eagerToolInput !== false && { eager_input_streaming: true }),
    }));
    body["tool_choice"] = { type: request.toolChoice };
  }
  if (config.thinking !== false) body["thinking"] = { type: "adaptive", display: "summarized" };
  if (config.effort) body["output_config"] = { effort: config.effort };
  return body;
}

function toWireMessage(message: Message, model: string): WireMessage {
  if (message.role === "user") {
    return { role: "user", content: [{ type: "text", text: message.text }] };
  }

  if (message.role === "tool") {
    // All results for one assistant message go back together, in a single user message.
    return {
      role: "user",
      content: message.results.map((result) => ({
        type: "tool_result",
        tool_use_id: result.toolCallId,
        content: result.images?.length
          ? [
              { type: "text", text: result.content },
              ...result.images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } })),
            ]
          : result.content,
        ...(result.isError && { is_error: true }),
      })),
    };
  }

  const content: WireContent[] = [];
  for (const block of message.blocks) {
    if (block.type === "text") {
      if (block.text !== "") content.push({ type: "text", text: block.text });
    } else if (block.type === "tool_call") {
      content.push({ type: "tool_use", id: block.id, name: block.name, input: block.input });
    } else if (block.origin.provider === PROVIDER_ID && block.origin.model === model && isRecord(block.raw)) {
      // Thinking blocks are signed and tied to the model that wrote them. Send ours back
      // exactly as received; leave out any that came from another model or provider.
      content.push(block.raw);
    }
  }
  return { role: "assistant", content };
}

// ---------------------------------------------------------------------------
// Response: Anthropic stream events -> internal format
// ---------------------------------------------------------------------------

interface WireUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** The stream events we read. Fields we do not use are left out. */
type WireEvent =
  | { type: "message_start"; message?: { usage?: WireUsage } }
  | { type: "content_block_start"; index: number; content_block: Record<string, unknown> & { type: string } }
  | { type: "content_block_delta"; index: number; delta: Record<string, unknown> & { type: string } }
  | { type: "content_block_stop"; index: number }
  | {
      type: "message_delta";
      delta?: { stop_reason?: string | null; stop_details?: { category?: string | null } | null };
      usage?: WireUsage;
    }
  | { type: "message_stop" }
  | { type: "ping" }
  | { type: "error"; error?: { type?: string; message?: string } };

/** A content block while it is still streaming. */
type OpenBlock =
  | { kind: "text"; text: string }
  | { kind: "tool_call"; id: string; name: string; json: string }
  // `raw` is the API's own block. We fill in its fields as they stream and keep the rest as sent.
  | { kind: "reasoning"; raw: Record<string, unknown> }
  | { kind: "ignored" };

class ResponseAssembler {
  private readonly open = new Map<number, OpenBlock>();
  private readonly blocks: AssistantBlock[] = [];
  private usage = { ...EMPTY_USAGE };
  private stopReason: string | null = null;
  private refusalCategory: string | undefined;
  private finished = false;

  constructor(
    private readonly model: string,
    private readonly onDelta: (delta: StreamDelta) => void,
  ) {}

  handle(event: WireEvent): void {
    switch (event.type) {
      case "message_start":
        this.readUsage(event.message?.usage);
        break;

      case "content_block_start": {
        const block = event.content_block;
        if (block.type === "text") {
          this.open.set(event.index, { kind: "text", text: asString(block["text"]) });
        } else if (block.type === "tool_use") {
          const id = asString(block["id"]);
          const name = asString(block["name"]);
          this.open.set(event.index, { kind: "tool_call", id, name, json: "" });
          this.onDelta({ type: "tool_call_started", id, name });
        } else if (block.type === "thinking" || block.type === "redacted_thinking") {
          this.open.set(event.index, { kind: "reasoning", raw: { ...block } });
        } else {
          this.open.set(event.index, { kind: "ignored" });
        }
        break;
      }

      case "content_block_delta": {
        const block = this.open.get(event.index);
        const delta = event.delta;
        if (!block) break;
        if (block.kind === "text" && delta.type === "text_delta") {
          const text = asString(delta["text"]);
          block.text += text;
          this.onDelta({ type: "text", text });
        } else if (block.kind === "tool_call" && delta.type === "input_json_delta") {
          const json = asString(delta["partial_json"]);
          block.json += json;
          if (json !== "") this.onDelta({ type: "tool_call_input", id: block.id, json });
        } else if (block.kind === "reasoning" && delta.type === "thinking_delta") {
          const text = asString(delta["thinking"]);
          block.raw["thinking"] = asString(block.raw["thinking"]) + text;
          this.onDelta({ type: "reasoning", text });
        } else if (block.kind === "reasoning" && delta.type === "signature_delta") {
          block.raw["signature"] = asString(block.raw["signature"]) + asString(delta["signature"]);
        }
        break;
      }

      case "content_block_stop": {
        const block = this.open.get(event.index);
        this.open.delete(event.index);
        if (block) this.close(block);
        break;
      }

      case "message_delta":
        this.readUsage(event.usage);
        if (event.delta?.stop_reason) this.stopReason = event.delta.stop_reason;
        if (event.delta?.stop_details?.category) this.refusalCategory = event.delta.stop_details.category;
        break;

      case "message_stop":
        this.finished = true;
        break;

      case "error": {
        // The API can fail after it has started streaming, e.g. when it becomes overloaded.
        const type = event.error?.type ?? "error";
        const message = withFullStop(event.error?.message ?? "The stream failed");
        const kind = type === "overloaded_error" ? "overloaded" : type === "rate_limit_error" ? "rate_limit" : "server";
        throw new ProviderError(`anthropic stream error (${type}): ${message}`, { kind, retryable: true });
      }

      default:
        break; // "ping" and any event type added later
    }
  }

  finish(): ModelResponse {
    if (!this.finished) {
      // The connection closed before the end of the message, so what we have is incomplete.
      throw new ProviderError("anthropic closed the stream before the response was complete.", {
        kind: "network",
        retryable: true,
      });
    }
    const response: ModelResponse = {
      blocks: this.blocks,
      stopReason: toStopReason(this.stopReason),
      usage: this.usage,
    };
    if (this.refusalCategory) response.refusalCategory = this.refusalCategory;
    return response;
  }

  private close(block: OpenBlock): void {
    if (block.kind === "text") {
      this.blocks.push({ type: "text", text: block.text });
    } else if (block.kind === "tool_call") {
      this.blocks.push({ type: "tool_call", id: block.id, name: block.name, ...parseToolInput(block.json) });
    } else if (block.kind === "reasoning") {
      this.blocks.push({
        type: "reasoning",
        text: asString(block.raw["thinking"]),
        origin: { provider: PROVIDER_ID, model: this.model },
        raw: block.raw,
      });
    }
  }

  private readUsage(usage: WireUsage | undefined): void {
    if (!usage) return;
    // `message_start` has the input counts. `message_delta` repeats some and has the final output count.
    this.usage = {
      inputTokens: usage.input_tokens ?? this.usage.inputTokens,
      outputTokens: usage.output_tokens ?? this.usage.outputTokens,
      cacheReadTokens: usage.cache_read_input_tokens ?? this.usage.cacheReadTokens,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? this.usage.cacheWriteTokens,
    };
  }
}

function toStopReason(wire: string | null): StopReason {
  switch (wire) {
    case "tool_use":
      return "tool_calls";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "max_tokens";
    case "refusal":
      return "refusal";
    default:
      return "end"; // "end_turn", "stop_sequence"
  }
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
