// Turns "provider:model" from the command line into a model to call, for the scripts in
// this folder. Keys come from the environment (or a .env file) and nowhere else.

import { anthropic, OPENAI_COMPATIBLE_BASE_URLS, openAICompatible, type Provider } from "../src/agent";

export function makeProvider(spec: string): Provider {
  const colon = spec.indexOf(":");
  if (colon === -1) throw new Error(`"${spec}" should look like provider:model, e.g. anthropic:claude-opus-5-5`);
  const name = spec.slice(0, colon);
  const model = spec.slice(colon + 1);

  if (name === "anthropic") return anthropic({ apiKey: requireKey("ANTHROPIC_API_KEY"), model });
  if (name === "ollama") return openAICompatible({ id: name, baseUrl: OPENAI_COMPATIBLE_BASE_URLS.ollama, model });
  if (name === "openai" || name === "deepseek" || name === "openrouter" || name === "groq") {
    const apiKey = requireKey(`${name.toUpperCase()}_API_KEY`);
    return openAICompatible({ id: name, baseUrl: OPENAI_COMPATIBLE_BASE_URLS[name], model, apiKey });
  }
  throw new Error(`Unknown provider "${name}". Use anthropic, openai, deepseek, openrouter, groq or ollama.`);
}

/** Reads the models to use from `--models a,b` or OCTANE_MODELS, first choice first. */
export function providersFor(models: string | undefined): { chain: string[]; providers: Provider[] } {
  const chain = (models ?? process.env["OCTANE_MODELS"] ?? "anthropic:claude-opus-5-5").split(",").map((spec) => spec.trim());
  return { chain, providers: chain.map(makeProvider) };
}

/** Loads a .env file if there is one. Variables already set in the shell win over the file. */
export function loadEnv(): void {
  try {
    process.loadEnvFile(".env");
  } catch {
    // No .env file, which is fine.
  }
}

function requireKey(variable: string): string {
  const key = process.env[variable];
  if (!key) throw new Error(`Set ${variable} in your environment or in a .env file.`);
  return key;
}
