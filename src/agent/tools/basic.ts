// Two small tools for exercising the loop before the editor exists.

import { z } from "zod";
import { defineTool } from "../tools";

export const getTime = defineTool({
  name: "get_time",
  description: "Returns the current date and time in UTC, in ISO 8601 format.",
  input: z.strictObject({}),
  run: () => new Date().toISOString(),
});

export const calculate = defineTool({
  name: "calculate",
  description:
    "Evaluates an arithmetic expression and returns the number. Supports + - * / ^, parentheses " +
    "and decimals. Use this instead of doing arithmetic yourself.",
  input: z.strictObject({
    expression: z.string().max(200).describe('For example "(3 + 4) * 2.5"'),
  }),
  run: ({ expression }) => String(evaluate(expression)),
});

/**
 * A small recursive-descent parser, so we never pass model output to `eval`.
 * Each function handles one precedence level and calls the next-tighter one:
 *   sum -> product -> unary -> power -> atom
 */
export function evaluate(expression: string): number {
  const tokens = expression.match(/\d+\.?\d*|\.\d+|[-+*/^()]|\S/g) ?? [];
  let position = 0;

  const peek = () => tokens[position];
  const next = () => tokens[position++];

  function sum(): number {
    let value = product();
    for (let op = peek(); op === "+" || op === "-"; op = peek()) {
      next();
      const right = product();
      value = op === "+" ? value + right : value - right;
    }
    return value;
  }

  function product(): number {
    let value = unary();
    for (let op = peek(); op === "*" || op === "/"; op = peek()) {
      next();
      const right = unary();
      if (op === "/" && right === 0) throw new Error("Division by zero.");
      value = op === "*" ? value * right : value / right;
    }
    return value;
  }

  function unary(): number {
    if (peek() === "-") {
      next();
      return -unary();
    }
    return power();
  }

  function power(): number {
    const base = atom();
    if (peek() !== "^") return base;
    next();
    return base ** unary(); // right-associative: 2^3^2 is 2^(3^2)
  }

  function atom(): number {
    const token = next();
    if (token === undefined) throw new Error("The expression ended early.");
    if (token === "(") {
      const value = sum();
      if (next() !== ")") throw new Error('Missing ")".');
      return value;
    }
    const value = Number(token);
    if (Number.isNaN(value)) throw new Error(`Unexpected "${token}".`);
    return value;
  }

  const result = sum();
  if (position < tokens.length) throw new Error(`Unexpected "${tokens[position]}".`);
  if (!Number.isFinite(result)) throw new Error("The result is not a finite number.");
  return result;
}
