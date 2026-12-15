import { describe, expect, it } from "vitest";
import { buildMessages, MISSING_RESULT_TEXT } from "./context";
import { EventLog } from "./events";
import { EMPTY_USAGE, type AssistantBlock } from "./types";

function assistant(log: EventLog, blocks: AssistantBlock[]): void {
  log.append({
    type: "assistant_message",
    provider: "p",
    model: "m",
    blocks,
    stopReason: "tool_calls",
    usage: EMPTY_USAGE,
    timing: { firstTokenMs: null, totalMs: 0 },
  });
}

function result(log: EventLog, toolCallId: string, content: string, isError = false): void {
  log.append({ type: "tool_result", toolCallId, toolName: "t", content, isError, durationMs: 0 });
}

const call = (id: string): AssistantBlock => ({ type: "tool_call", id, name: "t", input: {} });

describe("buildMessages", () => {
  it("puts tool results after their assistant message, in the order the calls were made", () => {
    const log = new EventLog();
    log.append({ type: "user_message", text: "go" });
    assistant(log, [{ type: "text", text: "working" }, call("a"), call("b")]);
    result(log, "b", "second finished first");
    result(log, "a", "first", true);

    expect(buildMessages(log.all())).toEqual([
      { role: "user", text: "go" },
      { role: "assistant", blocks: [{ type: "text", text: "working" }, call("a"), call("b")] },
      {
        role: "tool",
        results: [
          { toolCallId: "a", content: "first", isError: true },
          { toolCallId: "b", content: "second finished first", isError: false },
        ],
      },
    ]);
  });

  it("fills in an error for a tool call that has no logged result", () => {
    const log = new EventLog();
    log.append({ type: "user_message", text: "go" });
    assistant(log, [call("a"), call("b")]);
    result(log, "a", "done");
    // The app closed before "b" finished.
    log.append({ type: "user_message", text: "are you there?" });

    const messages = buildMessages(log.all());
    expect(messages[2]).toEqual({
      role: "tool",
      results: [
        { toolCallId: "a", content: "done", isError: false },
        { toolCallId: "b", content: MISSING_RESULT_TEXT, isError: true },
      ],
    });
    expect(messages[3]).toEqual({ role: "user", text: "are you there?" });
  });

  it("puts what the app said after the user's own words", () => {
    const log = new EventLog();
    log.append({ type: "user_message", text: "make it red", context: "<editor_state>one box</editor_state>" });
    log.append({ type: "user_message", text: "thanks" });

    expect(buildMessages(log.all())).toEqual([
      { role: "user", text: "make it red\n\n<editor_state>one box</editor_state>" },
      { role: "user", text: "thanks" },
    ]);
  });

  it("keeps the pictures of a tool result, however old", () => {
    const picture = { mediaType: "image/jpeg", data: "AAAA" } as const;
    const log = new EventLog();
    log.append({ type: "user_message", text: "go" });
    assistant(log, [call("a")]);
    log.append({ type: "tool_result", toolCallId: "a", toolName: "look", content: "1 view", isError: false, images: [picture], durationMs: 0 });
    for (let i = 0; i < 20; i++) log.append({ type: "user_message", text: `more ${i}` });

    expect(buildMessages(log.all())[2]).toEqual({
      role: "tool",
      results: [{ toolCallId: "a", content: "1 view", isError: false, images: [picture] }],
    });
  });

  it("leaves notices out", () => {
    const log = new EventLog();
    log.append({ type: "user_message", text: "one" });
    log.append({ type: "notice", code: "cancelled", message: "Stopped by the user." });
    log.append({ type: "user_message", text: "two" });

    expect(buildMessages(log.all())).toEqual([
      { role: "user", text: "one" },
      { role: "user", text: "two" },
    ]);
  });

  it("shortens long tool results in the view and leaves the log complete", () => {
    const log = new EventLog();
    log.append({ type: "user_message", text: "go" });
    assistant(log, [call("a")]);
    result(log, "a", "x".repeat(50));

    const messages = buildMessages(log.all(), { maxToolResultChars: 10 });
    const tool = messages[2];
    expect(tool?.role === "tool" && tool.results[0]?.content).toBe(`${"x".repeat(10)}\n[40 more characters not shown]`);

    const logged = log.all()[2];
    expect(logged?.type === "tool_result" && logged.content).toHaveLength(50);
  });

  it("gives the same messages every time for the same log", () => {
    const log = new EventLog();
    log.append({ type: "user_message", text: "go" });
    assistant(log, [call("a")]);
    result(log, "a", "ok");

    expect(buildMessages(log.all())).toEqual(buildMessages(log.all()));
  });
});
