import { describe, expect, it } from "vitest";
import { SSEDecoder } from "./sse";

function decode(chunks: string[]) {
  const decoder = new SSEDecoder();
  return chunks.flatMap((chunk) => decoder.push(chunk));
}

describe("SSEDecoder", () => {
  it("reads events separated by blank lines", () => {
    expect(decode(['event: a\ndata: {"n":1}\n\nevent: b\ndata: {"n":2}\n\n'])).toEqual([
      { event: "a", data: '{"n":1}' },
      { event: "b", data: '{"n":2}' },
    ]);
  });

  it("gives the same events however the text is cut into chunks", () => {
    const stream = 'event: a\r\ndata: {"text":"héllo"}\r\n\r\n: keep-alive\n\ndata: plain\n\n';
    const whole = decode([stream]);
    expect(whole).toEqual([{ event: "a", data: '{"text":"héllo"}' }, { event: undefined, data: "plain" }]);

    for (let size = 1; size < stream.length; size++) {
      const chunks = [];
      for (let start = 0; start < stream.length; start += size) chunks.push(stream.slice(start, start + size));
      expect(decode(chunks), `chunk size ${size}`).toEqual(whole);
    }
  });

  it("joins several data lines with newlines", () => {
    expect(decode(["data: one\ndata: two\n\n"])).toEqual([{ event: undefined, data: "one\ntwo" }]);
  });

  it("holds back an event until its closing blank line arrives", () => {
    const decoder = new SSEDecoder();
    expect(decoder.push('data: {"cut":"off')).toEqual([]);
    expect(decoder.push('"}\n')).toEqual([]);
    expect(decoder.push("\n")).toEqual([{ event: undefined, data: '{"cut":"off"}' }]);
  });
});
