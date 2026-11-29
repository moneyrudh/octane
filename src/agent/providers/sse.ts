// A parser for Server-Sent Events, the format every provider uses for streaming.
//
// The stream is text. Each event is a few "field: value" lines followed by a blank line:
//
//   event: content_block_delta
//   data: {"type":"content_block_delta", ...}
//
// Network chunks can end anywhere, even in the middle of a line, so we keep the unfinished
// tail in a buffer until the rest of it arrives. An event that never gets its closing blank
// line (the connection dropped) is never returned, so callers only see whole events.

export interface SSEEvent {
  /** The `event:` field, if the server sent one. */
  event?: string;
  /** The `data:` field. Several data lines are joined with a newline. */
  data: string;
}

export class SSEDecoder {
  private buffer = "";
  private eventName: string | undefined;
  private dataLines: string[] = [];

  /** Feeds in the next piece of text and returns the events it completed. */
  push(text: string): SSEEvent[] {
    this.buffer += text;
    const events: SSEEvent[] = [];

    for (;;) {
      const match = /\r\n|\n|\r/.exec(this.buffer);
      if (!match) break;
      // A "\r" at the very end may be the first half of a "\r\n" split across two chunks.
      if (match[0] === "\r" && match.index === this.buffer.length - 1) break;

      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      const event = this.readLine(line);
      if (event) events.push(event);
    }
    return events;
  }

  private readLine(line: string): SSEEvent | undefined {
    if (line === "") {
      // A blank line ends the event.
      if (this.dataLines.length === 0) {
        this.eventName = undefined;
        return undefined;
      }
      const event: SSEEvent = { event: this.eventName, data: this.dataLines.join("\n") };
      this.eventName = undefined;
      this.dataLines = [];
      return event;
    }
    if (line.startsWith(":")) return undefined; // a comment, used by servers as a keep-alive

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "event") this.eventName = value;
    else if (field === "data") this.dataLines.push(value);
    // Other fields ("id", "retry") are not used by any provider we call.
    return undefined;
  }
}
