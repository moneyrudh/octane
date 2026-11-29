import { describe, expect, it } from "vitest";
import { EventLog, SCHEMA_VERSION, type SessionEvent } from "./events";

function testLog(): EventLog {
  let count = 0;
  return new EventLog({ newId: () => `e${count++}`, now: () => new Date("2026-01-01T00:00:00Z") });
}

describe("EventLog", () => {
  it("adds id, seq, time and schema version to each event", () => {
    const log = testLog();
    log.append({ type: "user_message", text: "hi" });
    const second = log.append({ type: "notice", code: "retry", message: "again" });

    expect(second).toEqual({
      type: "notice",
      code: "retry",
      message: "again",
      id: "e1",
      seq: 1,
      time: "2026-01-01T00:00:00.000Z",
      v: SCHEMA_VERSION,
    });
    expect(log.all().map((event) => event.seq)).toEqual([0, 1]);
  });

  it("stores events that cannot be changed afterwards", () => {
    const log = testLog();
    const blocks = [{ type: "text" as const, text: "hello" }];
    const stored = log.append({
      type: "assistant_message",
      provider: "p",
      model: "m",
      blocks,
      stopReason: "end",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      timing: { firstTokenMs: 1, totalMs: 2 },
    });

    expect(() => {
      (stored as { type: string }).type = "notice";
    }).toThrow(TypeError);
    expect(() => {
      if (stored.type === "assistant_message") stored.blocks.push({ type: "text", text: "extra" });
    }).toThrow(TypeError);

    // The caller's own array is a separate copy and stays usable.
    blocks.push({ type: "text", text: "mine" });
    expect(stored.type === "assistant_message" && stored.blocks).toHaveLength(1);
  });

  it("tells subscribers about new events until they unsubscribe", () => {
    const log = testLog();
    const seen: SessionEvent[] = [];
    const stop = log.subscribe((event) => seen.push(event));

    log.append({ type: "user_message", text: "one" });
    stop();
    log.append({ type: "user_message", text: "two" });

    expect(seen.map((event) => event.seq)).toEqual([0]);
  });

  it("round-trips through JSONL and keeps appending after the loaded events", () => {
    const log = testLog();
    log.append({ type: "user_message", text: "line one\nline two" });
    log.append({ type: "tool_result", toolCallId: "t1", toolName: "x", content: "ok", isError: false, durationMs: 3 });

    const loaded = EventLog.fromJSONL(log.toJSONL());
    expect(loaded.all()).toEqual(log.all());

    expect(loaded.append({ type: "user_message", text: "next" }).seq).toBe(2);
  });

  it("refuses logs it does not understand", () => {
    const good = testLog();
    good.append({ type: "user_message", text: "hi" });
    const line = good.toJSONL();

    expect(() => EventLog.fromJSONL(line.replace(`"v":${SCHEMA_VERSION}`, '"v":999'))).toThrow(/schema version 999/);
    expect(() => EventLog.fromJSONL(line.replace("user_message", "mystery"))).toThrow(/unknown event type/);
    expect(() => EventLog.fromJSONL(line.replace('"seq":0', '"seq":5'))).toThrow(/expected seq 0/);
    expect(() => EventLog.fromJSONL("{not json")).toThrow(/not valid JSON/);
  });
});
