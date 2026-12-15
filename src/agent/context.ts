// Builds the messages sent to the model from the event log. This is a view: it can shorten
// or repair what the model sees, and the log itself stays untouched.
//
// The view must be a pure function of the log. Providers cache the start of a conversation
// and Anthropic checks that earlier messages come back unchanged, so the same events must
// always produce the same messages.

import type { SessionEvent, ToolResultEvent } from "./events";
import type { Message, ToolResult } from "./types";

export interface ContextOptions {
  /** Longer tool results are cut to this many characters in the view. */
  maxToolResultChars?: number;
}

const DEFAULT_MAX_TOOL_RESULT_CHARS = 20_000;

/** Used when a tool call has no logged result, e.g. the app closed while the tool ran. */
export const MISSING_RESULT_TEXT = "No result was recorded for this call. It was interrupted before it finished.";

export function buildMessages(events: readonly SessionEvent[], options: ContextOptions = {}): Message[] {
  const maxChars = options.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS;

  const resultsByCallId = new Map<string, ToolResultEvent>();
  for (const event of events) {
    if (event.type === "tool_result") resultsByCallId.set(event.toolCallId, event);
  }

  const messages: Message[] = [];
  for (const event of events) {
    if (event.type === "user_message") {
      messages.push({ role: "user", text: event.context ? `${event.text}\n\n${event.context}` : event.text });
    } else if (event.type === "assistant_message") {
      messages.push({ role: "assistant", blocks: [...event.blocks] });

      // Every tool call must be followed by a result, in the order the calls were made.
      // Results are logged as tools finish, which can be a different order.
      const results: ToolResult[] = [];
      for (const block of event.blocks) {
        if (block.type !== "tool_call") continue;
        const result = resultsByCallId.get(block.id);
        results.push(
          result
            ? {
                toolCallId: block.id,
                content: truncate(result.content, maxChars),
                isError: result.isError,
                // Pictures are never dropped from the view later on: providers cache the
                // conversation so far, and Anthropic refuses a history that was edited.
                ...(result.images && { images: [...result.images] }),
              }
            : { toolCallId: block.id, content: MISSING_RESULT_TEXT, isError: true },
        );
      }
      if (results.length > 0) messages.push({ role: "tool", results });
    }
    // Tool results were placed above. Notices are for the user, not the model.
  }
  return messages;
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const cut = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n[${cut} more characters not shown]`;
}
