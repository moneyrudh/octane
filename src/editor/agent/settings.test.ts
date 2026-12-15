import { describe, expect, it } from "vitest";
import { canSee, DEFAULT_SETTINGS, isReady, loadSettings, makeProvider, modelOf, saveSettings, SettingsStore, type AgentSettings } from "./settings";

class FakeStore {
  items = new Map<string, string>();
  blocked = false;
  getItem(key: string): string | null {
    if (this.blocked) throw new Error("blocked");
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.blocked) throw new Error("blocked");
    this.items.set(key, value);
  }
}

const withKey: AgentSettings = { ...DEFAULT_SETTINGS, keys: { anthropic: "test-key-not-real" } };

describe("the agent's settings", () => {
  it("needs a key for a provider that wants one, and a model", () => {
    expect(isReady(DEFAULT_SETTINGS)).toBe(false);
    expect(isReady(withKey)).toBe(true);
    expect(isReady({ ...withKey, keys: { anthropic: "   " } })).toBe(false);
    // OpenAI has no default model, so a key alone is not enough.
    expect(isReady({ ...DEFAULT_SETTINGS, provider: "openai", keys: { openai: "k" } })).toBe(false);
    expect(isReady({ ...DEFAULT_SETTINGS, provider: "openai", keys: { openai: "k" }, models: { openai: "some-model" } })).toBe(true);
    expect(isReady({ ...DEFAULT_SETTINGS, provider: "ollama", models: { ollama: "local" } })).toBe(true);
  });

  it("uses the provider's default model until the user names one", () => {
    expect(modelOf(withKey)).toBe("claude-opus-5-5");
    expect(modelOf({ ...withKey, models: { anthropic: " claude-fable-5-2 " } })).toBe("claude-fable-5-2");
  });

  it("makes the provider the settings describe, or none while they are incomplete", () => {
    expect(makeProvider(DEFAULT_SETTINGS)).toBeUndefined();
    expect(makeProvider(withKey)).toMatchObject({ id: "anthropic", model: "claude-opus-5-5" });
    expect(makeProvider({ ...DEFAULT_SETTINGS, provider: "deepseek", keys: { deepseek: "k" } })).toMatchObject({ id: "deepseek", model: "deepseek-chat" });
  });

  it("knows which providers can look at pictures, unless the user says otherwise", () => {
    expect(canSee(withKey)).toBe(true);
    expect(canSee({ ...DEFAULT_SETTINGS, provider: "ollama" })).toBe(false);
    expect(canSee({ ...DEFAULT_SETTINGS, provider: "ollama", vision: { ollama: true } })).toBe(true);
  });

  it("keeps what the user entered across visits", () => {
    const store = new FakeStore();
    expect(loadSettings(store)).toEqual(DEFAULT_SETTINGS);
    expect(saveSettings(withKey, store)).toBe(true);
    expect(loadSettings(store)).toEqual(withKey);
  });

  it("falls back to the defaults when what is stored is damaged or storage is blocked", () => {
    const store = new FakeStore();
    store.items.set("octane.agent", '{"provider":"nobody","keys":7}');
    expect(loadSettings(store)).toEqual(DEFAULT_SETTINGS);
    store.items.set("octane.agent", "{not json");
    expect(loadSettings(store)).toEqual(DEFAULT_SETTINGS);
    store.blocked = true;
    expect(loadSettings(store)).toEqual(DEFAULT_SETTINGS);
    expect(saveSettings(withKey, store)).toBe(false);
  });

  it("uses new settings at once, and says whether they could be stored", () => {
    const store = new FakeStore();
    const settings = new SettingsStore(store);
    let told = 0;
    settings.subscribe(() => told++);
    expect(settings.providers()).toEqual([]);

    expect(settings.set(withKey)).toBe(true);
    expect(told).toBe(1);
    expect(settings.providers()).toMatchObject([{ id: "anthropic" }]);

    store.blocked = true;
    expect(settings.set({ ...withKey, models: { anthropic: "claude-fable-5-2" } })).toBe(false);
    expect(settings.providers()).toMatchObject([{ model: "claude-fable-5-2" }]);
  });
});
