import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CANCELLED_TEXT, defineTool, executeToolCall, toolSpec, type AnyTool } from "./tools";
import { calculate, evaluate, getTime } from "./tools/basic";
import type { ToolCallBlock } from "./types";

const call = (name: string, input: Record<string, unknown>, extra: Partial<ToolCallBlock> = {}): ToolCallBlock => ({
  type: "tool_call",
  id: "c1",
  name,
  input,
  ...extra,
});

const toolMap = (...tools: AnyTool[]) => new Map(tools.map((tool) => [tool.name, tool]));
const live = () => new AbortController().signal;

describe("toolSpec", () => {
  it("describes the input as a JSON Schema that rejects unknown fields", () => {
    expect(toolSpec(calculate)).toEqual({
      name: "calculate",
      description: calculate.description,
      inputSchema: {
        type: "object",
        properties: {
          expression: { type: "string", maxLength: 200, description: 'For example "(3 + 4) * 2.5"' },
        },
        required: ["expression"],
        additionalProperties: false,
      },
    });
  });
});

describe("executeToolCall", () => {
  it("runs a tool with valid arguments", async () => {
    const outcome = await executeToolCall(call("calculate", { expression: "2 + 2" }), {
      tools: toolMap(calculate),
      signal: live(),
    });
    expect(outcome).toEqual({ content: "4", isError: false });
  });

  it("passes on the pictures a tool returns, and leaves the field out when there are none", async () => {
    const picture = { mediaType: "image/png", data: "AAAA" } as const;
    const camera = defineTool({
      name: "camera",
      description: "",
      input: z.strictObject({ shots: z.number() }),
      run: ({ shots }) => ({ text: `${shots} taken`, images: Array.from({ length: shots }, () => picture) }),
    });

    const two = await executeToolCall(call("camera", { shots: 2 }), { tools: toolMap(camera), signal: live() });
    const none = await executeToolCall(call("camera", { shots: 0 }), { tools: toolMap(camera), signal: live() });

    expect(two).toEqual({ content: "2 taken", isError: false, images: [picture, picture] });
    expect(none).toEqual({ content: "0 taken", isError: false });
  });

  it("reports an unknown tool and lists the real ones", async () => {
    const outcome = await executeToolCall(call("launch", {}), { tools: toolMap(calculate, getTime), signal: live() });
    expect(outcome.isError).toBe(true);
    expect(outcome.content).toContain("calculate, get_time");
  });

  it("rejects arguments that do not match the schema, without running the tool", async () => {
    let ran = false;
    const tool = defineTool({
      name: "t",
      description: "",
      input: z.strictObject({ count: z.number() }),
      run: () => {
        ran = true;
        return "ran";
      },
    });

    const wrongType = await executeToolCall(call("t", { count: "three" }), { tools: toolMap(tool), signal: live() });
    const extraField = await executeToolCall(call("t", { count: 3, other: 1 }), { tools: toolMap(tool), signal: live() });

    expect(wrongType.isError).toBe(true);
    expect(wrongType.content).toContain("count");
    expect(extraField.isError).toBe(true);
    expect(ran).toBe(false);
  });

  it("rejects arguments that were not valid JSON", async () => {
    const outcome = await executeToolCall(call("calculate", {}, { invalidJson: '{"expression": "1 +' }), {
      tools: toolMap(calculate),
      signal: live(),
    });
    expect(outcome.isError).toBe(true);
    expect(outcome.content).toContain("valid JSON");
  });

  it("turns a thrown error into an error result", async () => {
    const outcome = await executeToolCall(call("calculate", { expression: "1 / 0" }), {
      tools: toolMap(calculate),
      signal: live(),
    });
    expect(outcome).toEqual({ content: "Division by zero.", isError: true });
  });

  describe("approval", () => {
    const risky = defineTool({
      name: "risky",
      description: "",
      input: z.strictObject({}),
      needsApproval: true,
      run: () => "done",
    });

    it("refuses when there is nobody to ask", async () => {
      const outcome = await executeToolCall(call("risky", {}), { tools: toolMap(risky), signal: live() });
      expect(outcome.isError).toBe(true);
      expect(outcome.content).toContain("approval");
    });

    it("refuses when the user says no", async () => {
      const outcome = await executeToolCall(call("risky", {}), {
        tools: toolMap(risky),
        signal: live(),
        approve: () => Promise.resolve(false),
      });
      expect(outcome).toEqual({ content: "The user declined this action.", isError: true });
    });

    it("refuses when asking fails", async () => {
      const outcome = await executeToolCall(call("risky", {}), {
        tools: toolMap(risky),
        signal: live(),
        approve: () => Promise.reject(new Error("dialog closed")),
      });
      expect(outcome).toEqual({ content: "The user declined this action.", isError: true });
    });

    it("runs when the user says yes", async () => {
      const outcome = await executeToolCall(call("risky", {}), {
        tools: toolMap(risky),
        signal: live(),
        approve: () => Promise.resolve(true),
      });
      expect(outcome).toEqual({ content: "done", isError: false });
    });
  });

  it("stops waiting for a tool when the user cancels", async () => {
    const controller = new AbortController();
    const slow = defineTool({
      name: "slow",
      description: "",
      input: z.strictObject({}),
      run: () => new Promise<string>(() => undefined), // never finishes
    });

    const pending = executeToolCall(call("slow", {}), { tools: toolMap(slow), signal: controller.signal });
    controller.abort();

    expect(await pending).toEqual({ content: CANCELLED_TEXT, isError: true });
  });
});

describe("evaluate", () => {
  it.each([
    ["1 + 2 * 3", 7],
    ["(1 + 2) * 3", 9],
    ["2 ^ 3 ^ 2", 512],
    ["-2 ^ 2", -4],
    ["2 ^ -1", 0.5],
    ["10 / 4 - .5", 2],
    ["--3", 3],
  ])("%s = %d", (expression, expected) => {
    expect(evaluate(expression)).toBe(expected);
  });

  it.each(["", "1 +", "(1 + 2", "1 2", "2 * x", "1 / 0", "alert(1)"])("rejects %j", (expression) => {
    expect(() => evaluate(expression)).toThrow();
  });
});
