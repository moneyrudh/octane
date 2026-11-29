import type { ToolCallBlock } from "../types";

/**
 * Parses the arguments of a tool call, which arrive as JSON text.
 *
 * The text can be incomplete (the response was cut off) or simply wrong, so this never throws.
 * On failure it returns the raw text in `invalidJson`, and the loop tells the model to try again.
 */
export function parseToolInput(json: string): Pick<ToolCallBlock, "input" | "invalidJson"> {
  if (json.trim() === "") return { input: {} }; // a tool with no arguments
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return { input: value as Record<string, unknown> };
    }
  } catch {
    // Fall through.
  }
  return { input: {}, invalidJson: json };
}
