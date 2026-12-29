import { describe, expect, it } from "vitest";
import { ProviderError, type Message, type ModelRequest, type StreamDelta } from "../types";
import { anthropic, buildBody, type AnthropicConfig } from "./anthropic";
import { fakeFetch, fixture, type FakeResponse } from "./testing";

// The .sse fixtures follow the stream format in Anthropic's API reference. They were written
// by hand from that reference, not captured from a live call.

const config: AnthropicConfig = { apiKey: "test-key-not-real", model: "claude-opus-5-5" };

const request = (overrides: Partial<ModelRequest> = {}): ModelRequest => ({
  system: "You are helpful.",
  messages: [{ role: "user", text: "hi" }],
  tools: [{ name: "calculate", description: "Does sums.", inputSchema: { type: "object", properties: {} } }],
  toolChoice: "auto",
  ...overrides,
});

function run(response: FakeResponse, options: { signal?: AbortSignal; idleTimeoutMs?: number } = {}) {
  const fake = fakeFetch(response);
  const deltas: StreamDelta[] = [];
  const provider = anthropic({ ...config, fetch: fake.fetch, idleTimeoutMs: options.idleTimeoutMs });
  const result = provider.stream(request(), (delta) => deltas.push(delta), options.signal ?? new AbortController().signal);
  return { fake, deltas, result };
}

async function failure(promise: Promise<unknown>): Promise<ProviderError> {
  const error: unknown = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(ProviderError);
  return error as ProviderError;
}

describe("anthropic request", () => {
  it("sends the key in a header and never in the body", async () => {
    const { fake, result } = run({ body: fixture("anthropic-tool-use.sse") });
    await result;

    const call = fake.calls[0]!;
    expect(call.url).toBe("https://api.anthropic.com/v1/messages");
    expect(call.headers).toMatchObject({
      "x-api-key": "test-key-not-real",
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
      "content-type": "application/json",
    });
    expect(JSON.stringify(call.body)).not.toContain("test-key-not-real");
  });

  it("builds a streaming request with thinking, tools and cache marks", () => {
    expect(buildBody(config, request())).toEqual({
      model: "claude-opus-5-5",
      max_tokens: 32000,
      stream: true,
      system: [{ type: "text", text: "You are helpful.", cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }] }],
      tools: [
        {
          name: "calculate",
          description: "Does sums.",
          input_schema: { type: "object", properties: {} },
          eager_input_streaming: true,
        },
      ],
      tool_choice: { type: "auto" },
      thinking: { type: "adaptive", display: "summarized" },
    });
  });

  it("passes optional settings through", () => {
    const body = buildBody(
      { ...config, effort: "high", maxTokens: 1000, thinking: false, eagerToolInput: false },
      request({ toolChoice: "none", system: "" }),
    );
    expect(body).toMatchObject({ max_tokens: 1000, output_config: { effort: "high" }, tool_choice: { type: "none" } });
    expect(body).not.toHaveProperty("thinking");
    expect(body).not.toHaveProperty("system");
    expect(body["tools"]).toEqual([
      { name: "calculate", description: "Does sums.", input_schema: { type: "object", properties: {} } },
    ]);
  });

  it("sends tool calls and their results in Anthropic's shape", () => {
    const thinking = { type: "thinking", thinking: "hmm", signature: "sig-1" };
    const messages: Message[] = [
      { role: "user", text: "sum it" },
      {
        role: "assistant",
        blocks: [
          { type: "reasoning", text: "hmm", origin: { provider: "anthropic", model: "claude-opus-5-5" }, raw: thinking },
          { type: "text", text: "On it." },
          { type: "tool_call", id: "toolu_1", name: "calculate", input: { expression: "1+1" } },
          { type: "tool_call", id: "toolu_2", name: "calculate", input: {}, invalidJson: "{oops" },
        ],
      },
      {
        role: "tool",
        results: [
          { toolCallId: "toolu_1", content: "2", isError: false },
          { toolCallId: "toolu_2", content: "bad JSON", isError: true },
        ],
      },
    ];

    expect(buildBody(config, request({ messages }))["messages"]).toEqual([
      { role: "user", content: [{ type: "text", text: "sum it" }] },
      {
        role: "assistant",
        content: [
          thinking, // sent back exactly as it was received
          { type: "text", text: "On it." },
          { type: "tool_use", id: "toolu_1", name: "calculate", input: { expression: "1+1" } },
          { type: "tool_use", id: "toolu_2", name: "calculate", input: {} },
        ],
      },
      {
        // Both results in one user message.
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_1", content: "2" },
          { type: "tool_result", tool_use_id: "toolu_2", content: "bad JSON", is_error: true, cache_control: { type: "ephemeral" } },
        ],
      },
    ]);
  });

  it("sends the pictures of a tool result as image blocks after its text", () => {
    const messages: Message[] = [
      { role: "user", text: "how does it look?" },
      { role: "assistant", blocks: [{ type: "tool_call", id: "toolu_1", name: "look", input: {} }] },
      {
        role: "tool",
        results: [{ toolCallId: "toolu_1", content: "1 view: front", isError: false, images: [{ mediaType: "image/jpeg", data: "AAAA" }] }],
      },
    ];

    const wire = buildBody(config, request({ messages }))["messages"] as { content: unknown[] }[];
    expect(wire[2]?.content).toEqual([
      {
        type: "tool_result",
        tool_use_id: "toolu_1",
        content: [
          { type: "text", text: "1 view: front" },
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } },
        ],
        cache_control: { type: "ephemeral" },
      },
    ]);
  });

  it("leaves out reasoning that another model or provider produced", () => {
    const messages: Message[] = [
      { role: "user", text: "hi" },
      {
        role: "assistant",
        blocks: [
          { type: "reasoning", text: "a", origin: { provider: "anthropic", model: "claude-sonnet-5-5" }, raw: { type: "thinking", thinking: "a", signature: "s" } },
          { type: "reasoning", text: "b", origin: { provider: "deepseek", model: "deepseek-reasoner" } },
          { type: "text", text: "hello" },
        ],
      },
      { role: "user", text: "again" },
    ];

    const wire = buildBody(config, request({ messages }))["messages"] as { content: unknown[] }[];
    expect(wire[1]?.content).toEqual([{ type: "text", text: "hello" }]);
  });

  it("does not change the messages it is given", () => {
    const raw = Object.freeze({ type: "thinking", thinking: "t", signature: "s" });
    const messages: Message[] = [
      { role: "user", text: "hi" },
      { role: "assistant", blocks: [{ type: "reasoning", text: "t", origin: { provider: "anthropic", model: config.model }, raw }] },
    ];
    expect(() => buildBody(config, request({ messages }))).not.toThrow();
  });
});

describe("anthropic response", () => {
  it("assembles thinking, text and parallel tool calls from a stream", async () => {
    const { deltas, result } = run({ body: fixture("anthropic-tool-use.sse") });

    expect(await result).toEqual({
      blocks: [
        {
          type: "reasoning",
          text: "Two independent lookups, so call both at once.",
          origin: { provider: "anthropic", model: "claude-opus-5-5" },
          raw: {
            type: "thinking",
            thinking: "Two independent lookups, so call both at once.",
            signature: "EqQBCgIYAhIM1gbcDa9GJwZA2b3hGgxBdjrkzLoky3dl1pk=",
          },
        },
        { type: "text", text: "Let me check — one moment." },
        { type: "tool_call", id: "toolu_01A", name: "calculate", input: { expression: "(3 + 4) * 2.5" } },
        { type: "tool_call", id: "toolu_01B", name: "get_time", input: {} },
      ],
      stopReason: "tool_calls",
      usage: { inputTokens: 412, outputTokens: 96, cacheReadTokens: 1800, cacheWriteTokens: 0 },
    });

    expect(deltas.filter((delta) => delta.type !== "tool_call_input")).toEqual([
      { type: "reasoning", text: "Two independent lookups, " },
      { type: "reasoning", text: "so call both at once." },
      { type: "text", text: "Let me check — " },
      { type: "text", text: "one moment." },
      { type: "tool_call_started", id: "toolu_01A", name: "calculate" },
      { type: "tool_call_started", id: "toolu_01B", name: "get_time" },
    ]);
    // The arguments of each call arrive in pieces, which join up to the JSON of the finished call.
    const written = (id: string) => deltas.flatMap((delta) => (delta.type === "tool_call_input" && delta.id === id ? [delta.json] : [])).join("");
    expect(JSON.parse(written("toolu_01A"))).toEqual({ expression: "(3 + 4) * 2.5" });
    expect(deltas.findIndex((delta) => delta.type === "tool_call_input")).toBeGreaterThan(deltas.findIndex((delta) => delta.type === "tool_call_started"));
  });

  it("gives the same result whatever size the network chunks are", async () => {
    const body = fixture("anthropic-tool-use.sse");
    const expected = await run({ body, chunkSize: body.length }).result;
    for (const chunkSize of [1, 3, 64, 1000]) {
      expect(await run({ body, chunkSize }).result).toEqual(expected);
    }
  });

  it("marks tool arguments that were cut off as invalid instead of guessing", async () => {
    const { result } = run({ body: fixture("anthropic-cut-off.sse") });

    expect(await result).toMatchObject({
      stopReason: "max_tokens",
      blocks: [{ type: "tool_call", id: "toolu_02A", name: "calculate", input: {}, invalidJson: '{"expression": "1 + ' }],
    });
  });

  it("reports a refusal with its category", async () => {
    const { result } = run({ body: fixture("anthropic-refusal.sse") });
    expect(await result).toMatchObject({ stopReason: "refusal", refusalCategory: "cyber" });
  });
});

describe("anthropic errors", () => {
  it("turns a 429 into a retryable error with the wait the server asked for", async () => {
    const { result } = run({
      status: 429,
      headers: { "retry-after": "12" },
      body: '{"type":"error","error":{"type":"rate_limit_error","message":"Number of requests has exceeded your rate limit"}}',
    });
    const error = await failure(result);

    expect(error).toMatchObject({ kind: "rate_limit", retryable: true, status: 429, retryAfterMs: 12_000 });
    expect(error.message).toBe("anthropic returned 429: Number of requests has exceeded your rate limit.");
  });

  it.each([
    [529, "overloaded", true],
    [500, "server", true],
    [401, "auth", false],
    [400, "invalid_request", false],
  ] as const)("classifies status %d as %s", async (status, kind, retryable) => {
    const { result } = run({ status, body: '{"type":"error","error":{"type":"x","message":"nope"}}' });
    expect(await failure(result)).toMatchObject({ kind, retryable, status });
  });

  it("never puts the API key in an error message", async () => {
    const { result } = run({ status: 401, body: '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}' });
    expect((await failure(result)).message).not.toContain("test-key-not-real");
  });

  it("treats an error event in the middle of a stream as retryable", async () => {
    const { result } = run({ body: fixture("anthropic-overloaded-mid-stream.sse") });
    expect(await failure(result)).toMatchObject({ kind: "overloaded", retryable: true });
  });

  it("treats a stream that ends early as retryable", async () => {
    const body = fixture("anthropic-tool-use.sse");
    const { result } = run({ body: body.slice(0, body.indexOf("event: message_delta")) });
    expect(await failure(result)).toMatchObject({ kind: "network", retryable: true });
  });

  it("times out when the server stops sending", async () => {
    const { result } = run({ body: fixture("anthropic-tool-use.sse"), stallAfter: 300 }, { idleTimeoutMs: 20 });
    expect(await failure(result)).toMatchObject({ kind: "timeout", retryable: true });
  });

  it("reports a network failure as retryable", async () => {
    const provider = anthropic({ ...config, fetch: () => Promise.reject(new TypeError("fetch failed")) });
    const result = provider.stream(request(), () => undefined, new AbortController().signal);
    const error = await failure(result);
    expect(error).toMatchObject({ kind: "network", retryable: true });
    expect(error.message).toBe("Could not reach anthropic: fetch failed.");
  });

  it("stops with an abort error, not a provider error, when the user cancels", async () => {
    const controller = new AbortController();
    const { result } = run({ body: fixture("anthropic-tool-use.sse"), stallAfter: 300 }, { signal: controller.signal });
    setTimeout(() => controller.abort(), 5);

    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });
});
