// Runs the eval suite against a real model and prints what passed.
//
//   npm run eval                                      every case once, Anthropic's default model
//   npm run eval -- --models openai:<model>           another provider
//   npm run eval -- --case tree --runs 3              one case, three times
//   npm run eval -- --verbose                         also print what the agent said and did
//
// This makes real model calls with your key, which cost money: the whole suite is a few
// dozen calls. Keys are read from the environment or a .env file, as for `npm run chat`.
// A model's answers vary from run to run, so use --runs to tell a real change from luck.

import { parseArgs } from "node:util";
import { CASES } from "../src/evals/cases";
import { runCase, type CaseResult } from "../src/evals/run";
import { loadEnv, providersFor } from "./providers";

const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;
const red = (text: string) => `\x1b[31m${text}\x1b[0m`;
const green = (text: string) => `\x1b[32m${text}\x1b[0m`;

async function main(): Promise<void> {
  loadEnv();
  const { values } = parseArgs({
    options: { models: { type: "string" }, case: { type: "string" }, runs: { type: "string" }, verbose: { type: "boolean" } },
  });
  const { chain, providers } = providersFor(values.models);
  const runs = Math.max(1, Number(values.runs ?? 1) || 1);
  const wanted = values.case;
  const cases = wanted ? CASES.filter((each) => each.name.includes(wanted)) : CASES;
  if (cases.length === 0) throw new Error(`No case matches "${wanted}". The cases are: ${CASES.map((each) => each.name).join(", ")}.`);

  console.log(dim(`octane evals. Models: ${chain.join(" → ")}. ${cases.length} cases × ${runs} run(s).`));
  const results: CaseResult[] = [];
  for (const evalCase of cases) {
    for (let run = 0; run < runs; run++) {
      const result = await runCase(evalCase, providers);
      results.push(result);
      const numbers = `${result.rounds} calls, ${result.toolCalls} tools${result.toolErrors ? ` (${result.toolErrors} failed)` : ""}, ${(result.totalMs / 1000).toFixed(1)}s, first token ${result.firstTokenMs ?? "-"}ms, ${result.inputTokens} in / ${result.outputTokens} out`;
      console.log(`${result.passed ? green("pass") : red("FAIL")}  ${evalCase.name.padEnd(10)} ${dim(numbers)}`);
      for (const problem of result.problems) console.log(red(`      ${problem}`));
      if (values.verbose) {
        for (const event of result.events) {
          if (event.type === "tool_result") console.log(dim(`      ${event.isError ? "✗" : "✓"} ${event.toolName}: ${event.content.split("\n")[0]}`));
        }
        console.log(dim(`      "${result.answer}"`));
      }
    }
  }

  const passed = results.filter((result) => result.passed).length;
  const sum = (pick: (result: CaseResult) => number) => results.reduce((total, result) => total + pick(result), 0);
  console.log(
    `\n${passed === results.length ? green(`${passed}/${results.length} passed`) : red(`${passed}/${results.length} passed`)}` +
      dim(`  ${sum((r) => r.rounds)} model calls, ${sum((r) => r.inputTokens)} tokens in, ${sum((r) => r.outputTokens)} out, ${(sum((r) => r.totalMs) / 1000).toFixed(0)}s`),
  );
  if (passed < results.length) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(red(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
