// Which model the agent talks to, and the user's key for it. Both are kept in this browser
// only (localStorage). A key is sent to its own provider and nowhere else, and is never
// written to the session log, to the console or into an error message.

import { z } from "zod";
import { anthropic, OPENAI_COMPATIBLE_BASE_URLS, openAICompatible, type Provider } from "../../agent";
import { practiceModel } from "./practice";

export interface ProviderInfo {
  readonly label: string;
  /** The model used when the user has not named one. Empty where there is no safe guess. */
  readonly defaultModel: string;
  /** Shown in the empty model field as an example of what to type. */
  readonly modelHint: string;
  readonly needsKey: boolean;
  /** Whether its models can usually look at pictures. The user can change this per provider. */
  readonly vision: boolean;
}

export const PROVIDERS = {
  anthropic: { label: "Anthropic (Claude)", defaultModel: "claude-opus-5-5", modelHint: "claude-opus-5-5", needsKey: true, vision: true },
  openai: { label: "OpenAI", defaultModel: "", modelHint: "the name of a model", needsKey: true, vision: true },
  openrouter: { label: "OpenRouter", defaultModel: "", modelHint: "vendor/model", needsKey: true, vision: true },
  deepseek: { label: "DeepSeek", defaultModel: "deepseek-chat", modelHint: "deepseek-chat", needsKey: true, vision: false },
  groq: { label: "Groq", defaultModel: "", modelHint: "the name of a model", needsKey: true, vision: false },
  ollama: { label: "Ollama (on this computer)", defaultModel: "", modelHint: "a model you have pulled", needsKey: false, vision: false },
  // Not a model: fixed turns for working on the editor without paying for one. See practice.ts.
  practice: { label: "Practice (no model, free)", defaultModel: "practice", modelHint: "nothing to choose", needsKey: false, vision: true },
} as const satisfies Record<string, ProviderInfo>;

export type ProviderId = keyof typeof PROVIDERS;
/** The providers on offer. The practice model is for development, so a built app does not list it. */
export const PROVIDER_IDS = (Object.keys(PROVIDERS) as ProviderId[]).filter((id) => id !== "practice" || import.meta.env.DEV);

const perProvider = <T extends z.ZodType>(value: T) => z.partialRecord(z.enum(PROVIDER_IDS), value);

const SettingsSchema = z.object({
  provider: z.enum(PROVIDER_IDS),
  models: perProvider(z.string().max(200)),
  keys: perProvider(z.string().max(500)),
  vision: perProvider(z.boolean()),
});

/** The choice of provider, and what the user has entered for each one, so switching back and forth loses nothing. */
export type AgentSettings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: AgentSettings = { provider: "anthropic", models: {}, keys: {}, vision: {} };

const STORAGE_KEY = "octane.agent";

type Store = Pick<Storage, "getItem" | "setItem">;

/** Reads the saved settings. Anything missing, unreadable or blocked gives the defaults. */
export function loadSettings(store: Store | undefined = browserStore()): AgentSettings {
  try {
    const parsed = SettingsSchema.safeParse(JSON.parse(store?.getItem(STORAGE_KEY) ?? "null"));
    return parsed.success ? parsed.data : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** Returns false if the browser would not store them, as some do in private windows. */
export function saveSettings(settings: AgentSettings, store: Store | undefined = browserStore()): boolean {
  try {
    if (!store) return false;
    store.setItem(STORAGE_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

export function modelOf(settings: AgentSettings): string {
  return settings.models[settings.provider]?.trim() || PROVIDERS[settings.provider].defaultModel;
}

export function canSee(settings: AgentSettings): boolean {
  return settings.vision[settings.provider] ?? PROVIDERS[settings.provider].vision;
}

/** True once there is enough to make a call: a model, and a key where the provider wants one. */
export function isReady(settings: AgentSettings): boolean {
  const key = settings.keys[settings.provider]?.trim() ?? "";
  return modelOf(settings) !== "" && (key !== "" || !PROVIDERS[settings.provider].needsKey);
}

/** The model to call, or nothing while the settings are incomplete. */
export function makeProvider(settings: AgentSettings): Provider | undefined {
  if (!isReady(settings)) return undefined;
  const { provider } = settings;
  const model = modelOf(settings);
  const apiKey = settings.keys[provider]?.trim() || undefined;
  if (provider === "practice") return practiceModel();
  if (provider === "anthropic") return anthropic({ apiKey: apiKey ?? "", model });
  return openAICompatible({ id: provider, baseUrl: OPENAI_COMPATIBLE_BASE_URLS[provider], model, apiKey, vision: canSee(settings) });
}

function browserStore(): Store | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined; // some browsers throw on the very mention of it when storage is blocked
  }
}

/** The settings while the app runs. The chat panel shows and changes them; the session reads them at the start of each turn. */
export class SettingsStore {
  private settings: AgentSettings;
  private listeners = new Set<() => void>();

  constructor(private readonly store: Store | undefined = browserStore()) {
    this.settings = loadSettings(store);
  }

  // Arrow functions, so they can be handed to React's useSyncExternalStore as they are.
  get = (): AgentSettings => this.settings;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Returns false if the settings are in use but could not be stored, so they will be gone after a reload. */
  set(settings: AgentSettings): boolean {
    this.settings = settings;
    const stored = saveSettings(settings, this.store);
    for (const listener of this.listeners) listener();
    return stored;
  }

  /** The models to call right now: one, or none while the settings are incomplete. */
  providers = (): Provider[] => {
    const provider = makeProvider(this.settings);
    return provider ? [provider] : [];
  };
}
