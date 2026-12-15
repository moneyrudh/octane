import { describe, expect, it } from "vitest";
import { z } from "zod";
import { EventLog, type SessionEvent } from "./events";
import { runTurn, type TurnOptions } from "./loop";
import { abortError } from "./retry";
import { defineTool, type AnyTool } from "./tools";
import {
  EMPTY_USAGE,
  ProviderError,
  type AssistantBlock,
  type ModelRequest,
  type ModelResponse,
  type Provider,
  type StopReason,
} from "./types";

// ---------------------------------------------------------------------------
// A stand-in for a model: it plays back a fixed list of steps, one per call, and remembers
// the requests it was sent. No network is involved.
// ---------------------------------------------------------------------------

type Step = ModelResponse | Error | ((signal: AbortSignal) => Promise<ModelResponse>);

interface ScriptedProvider extends Provider {
  requests: ModelRequest[];
}

function scripted(steps: Step[], id = "fake", model = "model-a"): ScriptedProvider {
  const requests: ModelRequest[] = [];
  let calls = 0;
  return {
    id,
    model,
    requests,
    async stream(request, onDelta, signal) {
      requests.push(structuredClone(request));
      const step = steps[calls++];
      if (step === undefined) throw new Error(`${id} was called more times than the test scripted`);
      if (step instanceof Error) throw step;
      if (typeof step === "function") return step(signal);
      for (const block of step.blocks) {
        if (block.type === "text") onDelta({ type: "text", text: block.text });
      }
      return step;
    },
  };
}

function reply(blocks: AssistantBlock[], stopReason?: StopReason): ModelResponse {
  const hasCalls = blocks.some((block) => block.type === "tool_call");
  return { blocks, stopReason: stopReason ?? (hasCalls ? "tool_calls" : "end"), usage: EMPTY_USAGE };
}

const text = (value: string): AssistantBlock => ({ type: "text", text: value });
const call = (id: string, name: string, input: Record<string, unknown> = {}): AssistantBlock => ({
  type: "tool_call",
  id,
  name,
  input,
});

const overloaded = () => new ProviderError("fake returned 529: Overloaded.", { kind: "overloaded", retryable: true, status: 529 });

const echo = defineTool({
  name: "echo",
  description: "Returns its input.",
  input: z.strictObject({ value: z.string() }),
  run: ({ value }) => `echo: ${value}`,
});

function turn(overrides: Partial<TurnOptions> & Pick<TurnOptions, "providers">) {
  const log = overrides.log ?? new EventLog();
  const waits: number[] = [];
  const result = runTurn({
    log,
    tools: [echo],
    system: "be brief",
    userText: "hello",
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    ...overrides,
  });
  return { log, waits, result };
}

const types = (log: EventLog) => log.all().map((event) => (event.type === "notice" ? `notice:${event.code}` : event.type));
const toolResults = (log: EventLog) =>
  log.all().filter((event): event is Extract<SessionEvent, { type: "tool_result" }> => event.type === "tool_result");

// ---------------------------------------------------------------------------

describe("runTurn", () => {
  it("logs the user message and the answer when no tools are needed", async () => {
    const provider = scripted([reply([text("hi there")])]);
    const deltas: string[] = [];
    const { log, result } = turn({
      providers: [provider],
      onDelta: (delta) => {
        if (delta.type === "text") deltas.push(delta.text);
      },
    });

    expect(await result).toEqual({ status: "done", rounds: 1 });
    expect(types(log)).toEqual(["user_message", "assistant_message"]);
    expect(deltas).toEqual(["hi there"]);
    expect(provider.requests[0]).toMatchObject({
      system: "be brief",
      toolChoice: "auto",
      messages: [{ role: "user", text: "hello" }],
    });
    expect(provider.requests[0]?.tools.map((tool) => tool.name)).toEqual(["echo"]);
  });

  it("runs tool calls and sends all their results back in one message", async () => {
    const provider = scripted([
      reply([text("checking"), call("a", "echo", { value: "one" }), call("b", "echo", { value: "two" })]),
      reply([text("done")]),
    ]);
    const { log, result } = turn({ providers: [provider] });

    expect(await result).toEqual({ status: "done", rounds: 2 });
    expect(types(log)).toEqual(["user_message", "assistant_message", "tool_result", "tool_result", "assistant_message"]);
    expect(provider.requests[1]?.messages.at(-1)).toEqual({
      role: "tool",
      results: [
        { toolCallId: "a", content: "echo: one", isError: false },
        { toolCallId: "b", content: "echo: two", isError: false },
      ],
    });
  });

  it("runs the tool calls of one response at the same time", async () => {
    let running = 0;
    let mostAtOnce = 0;
    const slow = defineTool({
      name: "slow",
      description: "",
      input: z.strictObject({}),
      async run() {
        running++;
        mostAtOnce = Math.max(mostAtOnce, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return "ok";
      },
    });
    const provider = scripted([reply([call("a", "slow"), call("b", "slow"), call("c", "slow")]), reply([text("done")])]);

    await turn({ providers: [provider], tools: [slow] }).result;

    expect(mostAtOnce).toBe(3);
  });

  it("answers bad tool calls with errors and lets the model continue", async () => {
    const failing = defineTool({
      name: "failing",
      description: "",
      input: z.strictObject({}),
      run: () => {
        throw new Error("disk is full");
      },
    });
    const provider = scripted([
      reply([
        call("a", "missing"),
        call("b", "echo", { value: 42 }),
        { type: "tool_call", id: "c", name: "echo", input: {}, invalidJson: '{"value": "cut o' },
        call("d", "failing"),
      ]),
      reply([text("sorry")]),
    ]);
    const { log, result } = turn({ providers: [provider], tools: [echo, failing] as AnyTool[] });

    expect(await result).toEqual({ status: "done", rounds: 2 });
    const results = toolResults(log);
    expect(results.map((event) => event.isError)).toEqual([true, true, true, true]);
    expect(results.find((event) => event.toolCallId === "a")?.content).toContain('no tool named "missing"');
    expect(results.find((event) => event.toolCallId === "b")?.content).toContain("Invalid arguments");
    expect(results.find((event) => event.toolCallId === "c")?.content).toContain("valid JSON");
    expect(results.find((event) => event.toolCallId === "d")?.content).toBe("disk is full");
  });

  it("switches tools off on the last allowed round to force an answer", async () => {
    const provider = scripted([
      reply([call("a", "echo", { value: "1" })]),
      reply([call("b", "echo", { value: "2" })]),
      reply([text("here is what I have")]),
    ]);
    const { log, result } = turn({ providers: [provider], limits: { maxRounds: 3 } });

    expect(await result).toEqual({ status: "done", rounds: 3 });
    expect(provider.requests.map((request) => request.toolChoice)).toEqual(["auto", "auto", "none"]);
    expect(types(log)).toContain("notice:budget");
  });

  it("gives every call past the tool call limit an error instead of running it", async () => {
    const provider = scripted([
      reply([call("a", "echo", { value: "1" }), call("b", "echo", { value: "2" }), call("c", "echo", { value: "3" })]),
      reply([text("ok")]),
    ]);
    const { log, result } = turn({ providers: [provider], limits: { maxToolCalls: 2 } });

    await result;
    // Results are logged as they finish, so look them up by call rather than by position.
    const byCall = new Map(toolResults(log).map((event) => [event.toolCallId, event]));
    expect(byCall.get("a")).toMatchObject({ content: "echo: 1", isError: false });
    expect(byCall.get("b")).toMatchObject({ content: "echo: 2", isError: false });
    expect(byCall.get("c")?.isError).toBe(true);
    expect(byCall.get("c")?.content).toContain("limit");
  });

  it("does not run tools from a response that was cut off, and lets the model try again", async () => {
    const provider = scripted([
      reply([call("a", "echo", { value: "1" })], "max_tokens"),
      reply([text("recovered")]),
    ]);
    const { log, result } = turn({ providers: [provider] });

    expect(await result).toEqual({ status: "done", rounds: 2 });
    expect(toolResults(log)[0]).toMatchObject({ isError: true });
    expect(toolResults(log)[0]?.content).toContain("cut off");
  });

  it("reports a cut-off answer", async () => {
    const provider = scripted([reply([text("this sentence never")], "max_tokens")]);
    const { log, result } = turn({ providers: [provider] });

    expect(await result).toEqual({ status: "max_tokens", rounds: 1 });
    expect(types(log)).toEqual(["user_message", "assistant_message", "notice:max_tokens"]);
  });

  it("keeps nothing from a refused response and runs none of its tools", async () => {
    const provider = scripted([
      { ...reply([text("partial"), call("a", "echo", { value: "1" })], "refusal"), refusalCategory: "cyber" },
    ]);
    const { log, result } = turn({ providers: [provider] });

    expect(await result).toEqual({ status: "refused", rounds: 1 });
    expect(types(log)).toEqual(["user_message", "notice:refusal"]);
    expect(log.all()[1]).toMatchObject({ message: "fake:model-a declined this request (cyber)." });
  });

  describe("retries and fallback", () => {
    it("retries a failed call with a growing wait, then succeeds", async () => {
      const provider = scripted([overloaded(), overloaded(), reply([text("finally")])]);
      const { log, waits, result } = turn({ providers: [provider], retry: { maxRetries: 2, baseDelayMs: 1000 } });

      expect(await result).toEqual({ status: "done", rounds: 1 });
      expect(types(log)).toEqual(["user_message", "notice:retry", "notice:retry", "assistant_message"]);
      expect(waits).toHaveLength(2);
      expect(waits[0]).toBeGreaterThanOrEqual(500);
      expect(waits[0]).toBeLessThanOrEqual(1000);
      expect(waits[1]).toBeGreaterThanOrEqual(1000);
      expect(waits[1]).toBeLessThanOrEqual(2000);
    });

    it("waits as long as the provider asks", async () => {
      const limited = new ProviderError("slow down.", { kind: "rate_limit", retryable: true, retryAfterMs: 7000 });
      const provider = scripted([limited, reply([text("ok")])]);
      const { waits, result } = turn({ providers: [provider] });

      await result;
      expect(waits).toEqual([7000]);
    });

    it("moves to the next model when retries run out, and stays there for the turn", async () => {
      const primary = scripted([overloaded(), overloaded()], "first", "big");
      const backup = scripted([reply([call("a", "echo", { value: "1" })]), reply([text("from backup")])], "second", "small");
      const { log, result } = turn({ providers: [primary, backup], retry: { maxRetries: 1 } });

      expect(await result).toEqual({ status: "done", rounds: 2 });
      expect(types(log)).toEqual([
        "user_message",
        "notice:retry",
        "notice:model_switch",
        "assistant_message",
        "tool_result",
        "assistant_message",
      ]);
      expect(primary.requests).toHaveLength(2);
      expect(backup.requests).toHaveLength(2);
      const answer = log.all().at(-1);
      expect(answer).toMatchObject({ provider: "second", model: "small" });
    });

    it("skips straight to the next model when the provider asks for a long wait", async () => {
      const limited = new ProviderError("come back later.", { kind: "rate_limit", retryable: true, retryAfterMs: 120_000 });
      const primary = scripted([limited], "first");
      const backup = scripted([reply([text("ok")])], "second");
      const { waits, result } = turn({ providers: [primary, backup] });

      expect(await result).toEqual({ status: "done", rounds: 1 });
      expect(waits).toEqual([]);
    });

    it("does not retry or fall back on an error that would fail again", async () => {
      const badKey = new ProviderError("fake returned 401: invalid x-api-key.", { kind: "auth", retryable: false, status: 401 });
      const primary = scripted([badKey], "first");
      const backup = scripted([], "second");
      const { log, result } = turn({ providers: [primary, backup] });

      expect(await result).toEqual({ status: "error", rounds: 0 });
      expect(types(log)).toEqual(["user_message", "notice:error"]);
      expect(backup.requests).toHaveLength(0);
    });

    it("gives up with an error when every model is unavailable", async () => {
      const primary = scripted([overloaded()], "first");
      const backup = scripted([overloaded()], "second");
      const { log, result } = turn({ providers: [primary, backup], retry: { maxRetries: 0 } });

      expect(await result).toEqual({ status: "error", rounds: 0 });
      expect(types(log)).toEqual(["user_message", "notice:model_switch", "notice:error"]);
    });
  });

  describe("cancelling", () => {
    it("stops while the model is responding and keeps nothing from that response", async () => {
      const controller = new AbortController();
      const provider = scripted([
        (signal) =>
          new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(abortError()));
            controller.abort();
          }),
      ]);
      const { log, result } = turn({ providers: [provider], signal: controller.signal });

      expect(await result).toEqual({ status: "cancelled", rounds: 0 });
      expect(types(log)).toEqual(["user_message", "notice:cancelled"]);
    });

    it("stops while a tool is running and still records a result for every call", async () => {
      const controller = new AbortController();
      const stuck = defineTool({
        name: "stuck",
        description: "",
        input: z.strictObject({}),
        run: () => {
          controller.abort();
          return new Promise<string>(() => undefined);
        },
      });
      const provider = scripted([reply([call("a", "stuck"), call("b", "stuck")])]);
      const { log, result } = turn({ providers: [provider], tools: [stuck], signal: controller.signal });

      expect(await result).toEqual({ status: "cancelled", rounds: 1 });
      expect(types(log)).toEqual(["user_message", "assistant_message", "tool_result", "tool_result", "notice:cancelled"]);
      expect(toolResults(log).every((event) => event.isError && event.content.includes("Cancelled"))).toBe(true);
    });

    it("stops during the wait before a retry", async () => {
      const controller = new AbortController();
      const provider = scripted([overloaded()]);
      const { log, result } = turn({
        providers: [provider],
        signal: controller.signal,
        sleep: () => {
          controller.abort();
          return Promise.reject(abortError());
        },
      });

      expect(await result).toEqual({ status: "cancelled", rounds: 0 });
      expect(types(log)).toEqual(["user_message", "notice:retry", "notice:cancelled"]);
    });
  });

  it("logs what the app said with the user's message, and the pictures a tool returned", async () => {
    const picture = { mediaType: "image/png", data: "AAAA" } as const;
    const look = defineTool({
      name: "look",
      description: "Takes a picture.",
      input: z.strictObject({}),
      run: () => ({ text: "1 view", images: [picture] }),
    });
    const provider = scripted([reply([call("a", "look")]), reply([text("looks fine")])]);
    const { log, result } = turn({ providers: [provider], tools: [look], userContext: "<editor_state>empty</editor_state>" });
    await result;

    expect(log.all()[0]).toMatchObject({ type: "user_message", text: "hello", context: "<editor_state>empty</editor_state>" });
    expect(toolResults(log)[0]).toMatchObject({ content: "1 view", images: [picture] });
    expect(provider.requests[1]?.messages).toEqual([
      { role: "user", text: "hello\n\n<editor_state>empty</editor_state>" },
      { role: "assistant", blocks: [call("a", "look")] },
      { role: "tool", results: [{ toolCallId: "a", content: "1 view", isError: false, images: [picture] }] },
    ]);
  });

  it("continues a conversation from the log on the next turn", async () => {
    const provider = scripted([reply([text("first answer")]), reply([text("second answer")])]);
    const log = new EventLog();

    await turn({ providers: [provider], log, userText: "one" }).result;
    await turn({ providers: [provider], log, userText: "two" }).result;

    expect(provider.requests[1]?.messages).toEqual([
      { role: "user", text: "one" },
      { role: "assistant", blocks: [text("first answer")] },
      { role: "user", text: "two" },
    ]);
  });
});
