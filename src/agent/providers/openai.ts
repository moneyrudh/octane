// Adapter for any API that speaks OpenAI's Chat Completions format: OpenAI itself, DeepSeek,
// OpenRouter, Groq, and a local Ollama. Only the base URL, key and model name differ.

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
import { streamSSE, type FetchFn } from "./http";
import { parseToolInput } from "./json";

export interface OpenAICompatibleConfig {
  /** Name used in events and error messages, e.g. "openai" or "deepseek". */
  id: string;
  baseUrl: string;
  model: string;
  /** Not needed for a local Ollama. */
  apiKey?: string;
  /**
   * Whether the model can look at pictures. When false, pictures in tool results are left
   * out and the model is told so; a model that cannot see would reject the whole request.
   */
  vision?: boolean;
  /** Extra fields for the request body, for options that only some providers have. */
  extraBody?: Record<string, unknown>;
  idleTimeoutMs?: number;
  /** For tests. */
  fetch?: FetchFn;
}

/** Base URLs of the services this adapter is known to work with. */
export const OPENAI_COMPATIBLE_BASE_URLS = {
  openai: "https://api.openai.com/v1",
  deepseek: "https://api.deepseek.com",
  openrouter: "https://openrouter.ai/api/v1",
  groq: "https://api.groq.com/openai/v1",
  ollama: "http://localhost:11434/v1",
} as const;

const DEFAULT_IDLE_TIMEOUT_MS = 90_000;

export function openAICompatible(config: OpenAICompatibleConfig): Provider {
  return {
    id: config.id,
    model: config.model,

    async stream(request, onDelta, signal) {
      const events = streamSSE({
        provider: config.id,
        url: `${config.baseUrl.replace(/\/$/, "")}/chat/completions`,
        headers: config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {},
        body: buildBody(config, request),
        signal,
        idleTimeoutMs: config.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
        fetch: config.fetch,
      });

      const assembler = new ResponseAssembler(config, onDelta);
      for await (const event of events) {
        if (event.data === "[DONE]") break; // the end-of-stream marker
        let chunk: WireChunk;
        try {
          chunk = JSON.parse(event.data) as WireChunk;
        } catch {
          throw new ProviderError(`${config.id} sent an event that is not valid JSON.`, {
            kind: "bad_response",
            retryable: true,
          });
        }
        assembler.handle(chunk);
      }
      return assembler.finish();
    },
  };
}

// ---------------------------------------------------------------------------
// Request: internal format -> Chat Completions wire format
// ---------------------------------------------------------------------------

type WirePart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

type WireMessage =
  | { role: "system" | "user"; content: string | WirePart[] }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

/** Exported for tests. */
export function buildBody(config: OpenAICompatibleConfig, request: ModelRequest): Record<string, unknown> {
  const messages: WireMessage[] = [];
  if (request.system !== "") messages.push({ role: "system", content: request.system });
  for (const message of request.messages) messages.push(...toWireMessages(message, config.vision !== false));

  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    stream: true,
    stream_options: { include_usage: true }, // adds token counts to the end of the stream
  };
  if (request.tools.length > 0) {
    body["tools"] = request.tools.map((tool) => ({
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
    }));
    body["tool_choice"] = request.toolChoice;
  }
  return { ...body, ...config.extraBody };
}

function toWireMessages(message: Message, vision: boolean): WireMessage[] {
  if (message.role === "user") return [{ role: "user", content: message.text }];

  if (message.role === "tool") {
    // This format has no error flag and wants one message per result. A result can only be
    // text here, so pictures follow in a user message of their own, each labelled with the
    // call it belongs to.
    const wire: WireMessage[] = [];
    const pictures: WirePart[] = [];
    for (const result of message.results) {
      const count = result.images?.length ?? 0;
      let content = result.isError ? `Error: ${result.content}` : result.content;
      if (count > 0 && vision) {
        content += `\n[${count === 1 ? "The picture is" : `The ${count} pictures are`} in the next message.]`;
        pictures.push({ type: "text", text: `Pictures from the result of call ${result.toolCallId}, in order:` });
        for (const image of result.images!) pictures.push({ type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.data}` } });
      } else if (count > 0) {
        content += `\n[${count === 1 ? "A picture was" : `${count} pictures were`} left out: this model cannot see pictures.]`;
      }
      wire.push({ role: "tool", tool_call_id: result.toolCallId, content });
    }
    if (pictures.length > 0) wire.push({ role: "user", content: pictures });
    return wire;
  }

  // Reasoning blocks are left out: this format has no standard way to send them back.
  const text = message.blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
  const toolCalls = message.blocks
    .filter((block) => block.type === "tool_call")
    .map((block) => ({
      id: block.id,
      type: "function" as const,
      // Arguments travel as JSON text here, not as an object.
      function: { name: block.name, arguments: JSON.stringify(block.input) },
    }));
  if (text === "" && toolCalls.length === 0) return [];
  return [
    { role: "assistant", content: text === "" ? null : text, ...(toolCalls.length > 0 && { tool_calls: toolCalls }) },
  ];
}

// ---------------------------------------------------------------------------
// Response: stream chunks -> internal format
// ---------------------------------------------------------------------------

interface WireChunk {
  choices?: {
    delta?: {
      content?: string | null;
      /** Reasoning text. DeepSeek calls it `reasoning_content`, OpenRouter `reasoning`. */
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: { index?: number; id?: string | null; function?: { name?: string | null; arguments?: string | null } }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number } | null;
  } | null;
  /** Some services report a failure inside the stream instead of with an HTTP status. */
  error?: { message?: string } | null;
}

interface OpenToolCall {
  id: string;
  name: string;
  json: string;
  announced: boolean;
}

class ResponseAssembler {
  private text = "";
  private reasoning = "";
  // Tool calls arrive in pieces. Each piece says which call it belongs to by `index`.
  private readonly toolCalls = new Map<number, OpenToolCall>();
  private usage = { ...EMPTY_USAGE };
  private finishReason: string | null = null;

  constructor(
    private readonly config: OpenAICompatibleConfig,
    private readonly onDelta: (delta: StreamDelta) => void,
  ) {}

  handle(chunk: WireChunk): void {
    if (chunk.error) {
      const message = chunk.error.message ?? "The stream failed";
      throw new ProviderError(`${this.config.id} stream error: ${message}.`, { kind: "server", retryable: true });
    }

    if (chunk.usage) {
      const cached = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
      this.usage = {
        // `prompt_tokens` counts cached tokens too. We report the two separately.
        inputTokens: (chunk.usage.prompt_tokens ?? 0) - cached,
        outputTokens: chunk.usage.completion_tokens ?? 0,
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
      };
    }

    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) this.finishReason = choice.finish_reason;

    const delta = choice.delta;
    if (!delta) return;

    const reasoning = delta.reasoning_content ?? delta.reasoning;
    if (reasoning) {
      this.reasoning += reasoning;
      this.onDelta({ type: "reasoning", text: reasoning });
    }
    if (delta.content) {
      this.text += delta.content;
      this.onDelta({ type: "text", text: delta.content });
    }

    for (const piece of delta.tool_calls ?? []) {
      const index = piece.index ?? 0;
      let call = this.toolCalls.get(index);
      if (!call) {
        call = { id: "", name: "", json: "", announced: false };
        this.toolCalls.set(index, call);
      }
      if (piece.id) call.id = piece.id;
      if (piece.function?.name) call.name += piece.function.name;
      const more = piece.function?.arguments ?? "";
      call.json += more;
      if (!call.announced && call.name !== "") {
        // Some local servers send no id. The loop needs one to match the result to the call.
        if (call.id === "") call.id = `call_${crypto.randomUUID()}`;
        call.announced = true;
        this.onDelta({ type: "tool_call_started", id: call.id, name: call.name });
        // Whatever arguments arrived before the call could be announced are passed on now.
        if (call.json !== "") this.onDelta({ type: "tool_call_input", id: call.id, json: call.json });
      } else if (call.announced && more !== "") {
        this.onDelta({ type: "tool_call_input", id: call.id, json: more });
      }
    }
  }

  finish(): ModelResponse {
    if (this.finishReason === null) {
      // The connection closed before the model finished, so what we have is incomplete.
      throw new ProviderError(`${this.config.id} closed the stream before the response was complete.`, {
        kind: "network",
        retryable: true,
      });
    }

    const blocks: AssistantBlock[] = [];
    if (this.reasoning !== "") {
      const origin = { provider: this.config.id, model: this.config.model };
      blocks.push({ type: "reasoning", text: this.reasoning, origin });
    }
    if (this.text !== "") blocks.push({ type: "text", text: this.text });

    const calls = [...this.toolCalls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
    for (const call of calls) {
      const id = call.id !== "" ? call.id : `call_${crypto.randomUUID()}`;
      blocks.push({ type: "tool_call", id, name: call.name, ...parseToolInput(call.json) });
    }

    return { blocks, stopReason: this.stopReason(calls.length > 0), usage: this.usage };
  }

  private stopReason(hasToolCalls: boolean): StopReason {
    if (this.finishReason === "length") return "max_tokens";
    if (this.finishReason === "content_filter") return "refusal";
    // Some services say "stop" even when they made tool calls, so go by what was sent.
    return hasToolCalls ? "tool_calls" : "end";
  }
}
