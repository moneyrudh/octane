import { describe, expect, it } from "vitest";
import { ProviderError, type Message, type ModelRequest, type StreamDelta } from "../types";
import { buildBody, openAICompatible, type OpenAICompatibleConfig } from "./openai";
import { fakeFetch, fixture, type FakeResponse } from "./testing";

// The .sse fixtures follow the Chat Completions streaming format as documented by OpenAI,
// DeepSeek (reasoning_content) and Ollama (tool calls without ids). They were written by hand
// from those references, not captured from live calls.

const config: OpenAICompatibleConfig = {
  id: "openai",
  baseUrl: "https://api.openai.com/v1/",
  model: "gpt-test",
  apiKey: "test-key-not-real",
};

const request = (overrides: Partial<ModelRequest> = {}): ModelRequest => ({
  system: "You are helpful.",
  messages: [{ role: "user", text: "hi" }],
  tools: [{ name: "calculate", description: "Does sums.", inputSchema: { type: "object", properties: {} } }],
  toolChoice: "auto",
  ...overrides,
});

function run(response: FakeResponse, overrides: Partial<OpenAICompatibleConfig> = {}) {
  const fake = fakeFetch(response);
  const deltas: StreamDelta[] = [];
  const provider = openAICompatible({ ...config, ...overrides, fetch: fake.fetch });
  const result = provider.stream(request(), (delta) => deltas.push(delta), new AbortController().signal);
  return { fake, deltas, result };
}

describe("openai-compatible request", () => {
  it("posts to chat/completions with a bearer key", async () => {
    const { fake, result } = run({ body: fixture("openai-tool-calls.sse") });
    await result;

    const call = fake.calls[0]!;
    expect(call.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(call.headers).toMatchObject({ authorization: "Bearer test-key-not-real" });
    expect(JSON.stringify(call.body)).not.toContain("test-key-not-real");
  });

  it("sends no authorization header when there is no key", async () => {
    const { fake, result } = run({ body: fixture("openai-no-ids.sse") }, { apiKey: undefined, id: "ollama" });
    await result;
    expect(fake.calls[0]?.headers).not.toHaveProperty("authorization");
  });

  it("builds a streaming request that asks for token counts", () => {
    expect(buildBody(config, request())).toEqual({
      model: "gpt-test",
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "hi" },
      ],
      tools: [
        { type: "function", function: { name: "calculate", description: "Does sums.", parameters: { type: "object", properties: {} } } },
      ],
      tool_choice: "auto",
    });
  });

  it("adds provider-specific fields from extraBody", () => {
    const body = buildBody({ ...config, extraBody: { max_completion_tokens: 500 } }, request({ toolChoice: "none" }));
    expect(body).toMatchObject({ max_completion_tokens: 500, tool_choice: "none" });
  });

  it("sends tool calls as JSON text and one message per result", () => {
    const messages: Message[] = [
      { role: "user", text: "sum it" },
      {
        role: "assistant",
        blocks: [
          { type: "reasoning", text: "thinking", origin: { provider: "anthropic", model: "claude-opus-5-5" }, raw: {} },
          { type: "text", text: "On it." },
          { type: "tool_call", id: "call_1", name: "calculate", input: { expression: "1+1" } },
          { type: "tool_call", id: "call_2", name: "calculate", input: { expression: "1/0" } },
        ],
      },
      {
        role: "tool",
        results: [
          { toolCallId: "call_1", content: "2", isError: false },
          { toolCallId: "call_2", content: "Division by zero.", isError: true },
        ],
      },
    ];

    expect(buildBody(config, request({ messages, system: "" }))["messages"]).toEqual([
      { role: "user", content: "sum it" },
      {
        role: "assistant",
        content: "On it.",
        tool_calls: [
          { id: "call_1", type: "function", function: { name: "calculate", arguments: '{"expression":"1+1"}' } },
          { id: "call_2", type: "function", function: { name: "calculate", arguments: '{"expression":"1/0"}' } },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "2" },
      { role: "tool", tool_call_id: "call_2", content: "Error: Division by zero." },
    ]);
  });

  const withPictures: Message[] = [
    { role: "user", text: "how does it look?" },
    {
      role: "assistant",
      blocks: [
        { type: "tool_call", id: "call_1", name: "look", input: {} },
        { type: "tool_call", id: "call_2", name: "calculate", input: { expression: "1+1" } },
      ],
    },
    {
      role: "tool",
      results: [
        { toolCallId: "call_1", content: "1 view: front", isError: false, images: [{ mediaType: "image/jpeg", data: "AAAA" }] },
        { toolCallId: "call_2", content: "2", isError: false },
      ],
    },
  ];

  it("sends the pictures of a tool result in a user message after all the results", () => {
    const wire = buildBody(config, request({ messages: withPictures, system: "" }))["messages"] as unknown[];
    expect(wire.slice(2)).toEqual([
      { role: "tool", tool_call_id: "call_1", content: "1 view: front\n[The picture is in the next message.]" },
      { role: "tool", tool_call_id: "call_2", content: "2" },
      {
        role: "user",
        content: [
          { type: "text", text: "Pictures from the result of call call_1, in order:" },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
        ],
      },
    ]);
  });

  it("leaves pictures out, and says so, for a model that cannot see", () => {
    const wire = buildBody({ ...config, vision: false }, request({ messages: withPictures, system: "" }))["messages"] as unknown[];
    expect(wire.slice(2)).toEqual([
      { role: "tool", tool_call_id: "call_1", content: "1 view: front\n[A picture was left out: this model cannot see pictures.]" },
      { role: "tool", tool_call_id: "call_2", content: "2" },
    ]);
  });
});

describe("openai-compatible response", () => {
  it("assembles text and interleaved tool call pieces from a stream", async () => {
    const { deltas, result } = run({ body: fixture("openai-tool-calls.sse") });

    expect(await result).toEqual({
      blocks: [
        { type: "text", text: "Checking both." },
        { type: "tool_call", id: "call_A", name: "calculate", input: { expression: "6*7" } },
        { type: "tool_call", id: "call_B", name: "get_time", input: {} },
      ],
      stopReason: "tool_calls",
      usage: { inputTokens: 260, outputTokens: 41, cacheReadTokens: 640, cacheWriteTokens: 0 },
    });
    expect(deltas.filter((delta) => delta.type !== "tool_call_input")).toEqual([
      { type: "text", text: "Checking " },
      { type: "text", text: "both." },
      { type: "tool_call_started", id: "call_A", name: "calculate" },
      { type: "tool_call_started", id: "call_B", name: "get_time" },
    ]);
    // The arguments of each call arrive in pieces, which join up to the JSON of the finished call.
    const written = (id: string) => deltas.flatMap((delta) => (delta.type === "tool_call_input" && delta.id === id ? [delta.json] : [])).join("");
    expect(JSON.parse(written("call_A"))).toEqual({ expression: "6*7" });
  });

  it("gives the same result whatever size the network chunks are", async () => {
    const body = fixture("openai-tool-calls.sse");
    const expected = await run({ body, chunkSize: body.length }).result;
    for (const chunkSize of [1, 3, 64, 1000]) {
      expect(await run({ body, chunkSize }).result).toEqual(expected);
    }
  });

  it("keeps reasoning text for display", async () => {
    const { deltas, result } = run({ body: fixture("openai-reasoning.sse") }, { id: "deepseek", model: "deepseek-reasoner" });

    expect(await result).toEqual({
      blocks: [
        { type: "reasoning", text: "The user wants a greeting.", origin: { provider: "deepseek", model: "deepseek-reasoner" } },
        { type: "text", text: "Hello!" },
      ],
      stopReason: "end",
      usage: { inputTokens: 12, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
    });
    expect(deltas.map((delta) => delta.type)).toEqual(["reasoning", "reasoning", "text"]);
  });

  it("makes up an id for tool calls that arrive without one, and trusts the calls over the finish reason", async () => {
    const { deltas, result } = run({ body: fixture("openai-no-ids.sse") });
    const response = await result;

    expect(response.stopReason).toBe("tool_calls");
    const block = response.blocks[0];
    expect(block).toMatchObject({ type: "tool_call", name: "get_time", input: {} });
    expect(block?.type === "tool_call" && block.id).toMatch(/^call_/);
    // The id announced while streaming is the id in the final response.
    expect(deltas[0]).toEqual({ type: "tool_call_started", id: block?.type === "tool_call" ? block.id : "", name: "get_time" });
  });

  it.each([
    ["length", "max_tokens"],
    ["content_filter", "refusal"],
  ])("maps finish reason %s to %s", async (finishReason, stopReason) => {
    const body = `data: {"choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":"${finishReason}"}]}\n\ndata: [DONE]\n\n`;
    expect((await run({ body }).result).stopReason).toBe(stopReason);
  });
});

describe("openai-compatible errors", () => {
  async function failure(promise: Promise<unknown>): Promise<ProviderError> {
    const error: unknown = await promise.then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(ProviderError);
    return error as ProviderError;
  }

  it("turns a 429 into a retryable error", async () => {
    const { result } = run({ status: 429, body: '{"error":{"message":"Rate limit reached","type":"requests","code":"rate_limit_exceeded"}}' });
    const error = await failure(result);
    expect(error).toMatchObject({ kind: "rate_limit", retryable: true, status: 429 });
    expect(error.message).toBe("openai returned 429: Rate limit reached.");
  });

  it("does not retry when the account is out of credit", async () => {
    const { result } = run({ status: 429, body: '{"error":{"message":"You exceeded your current quota","type":"insufficient_quota","code":"insufficient_quota"}}' });
    expect(await failure(result)).toMatchObject({ retryable: false });
  });

  it("shows the start of an error body that is not JSON", async () => {
    const { result } = run({ status: 502, body: "<html>Bad Gateway</html>" });
    const error = await failure(result);
    expect(error).toMatchObject({ kind: "server", retryable: true });
    expect(error.message).toContain("Bad Gateway");
  });

  it("treats an error object inside the stream as retryable", async () => {
    const { result } = run({ body: 'data: {"error":{"message":"upstream provider failed","code":502}}\n\n' });
    expect(await failure(result)).toMatchObject({ kind: "server", retryable: true });
  });

  it("treats a stream that ends before the finish reason as retryable", async () => {
    const body = fixture("openai-tool-calls.sse");
    const { result } = run({ body: body.slice(0, body.indexOf('"finish_reason":"tool_calls"') - 200) });
    expect(await failure(result)).toMatchObject({ kind: "network", retryable: true });
  });
});
