import { describe, expect, it } from "vitest";
import { newSessionId, sessionIdTime } from "./ids";

describe("newSessionId", () => {
  it("is a version 7 UUID", () => {
    for (let count = 0; count < 100; count++) {
      expect(newSessionId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  });

  it("starts with the creation time", () => {
    // The example timestamp from the UUID version 7 specification (RFC 9562).
    const time = Date.parse("2022-02-22T19:22:22.000Z");
    const id = newSessionId(time);
    expect(id.slice(0, 13)).toBe("017f22e2-79b0");
    expect(sessionIdTime(id).getTime()).toBe(time);
  });

  it("sorts by creation time", () => {
    const times = [1_700_000_000_000, 1_700_000_000_001, 1_700_000_086_400, 1_800_000_000_000, 255, 256];
    const ids = times.map((time) => newSessionId(time));
    const byId = [...ids].sort();
    const byTime = [...times].sort((a, b) => a - b).map((time) => ids[times.indexOf(time)]);
    expect(byId).toEqual(byTime);
  });

  it("does not repeat within one millisecond", () => {
    const ids = Array.from({ length: 1000 }, () => newSessionId(1_700_000_000_000));
    expect(new Set(ids).size).toBe(1000);
  });
});
