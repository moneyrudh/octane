import { Object3D } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryAssetStorage } from "../engine/render/assets";
import { starterScene, type Scene } from "../engine/scene/doc";
import { tree } from "../engine/scene/testing";
import { autosave, openProject, type ProjectStorage } from "./project";

class FakeStorage extends MemoryAssetStorage implements ProjectStorage {
  saved: unknown;
  session: string | undefined;
  unreadable: unknown;
  saves = 0;
  failLoad = false;
  failSave = false;

  loadScene(): Promise<unknown> {
    return this.failLoad ? Promise.reject(new Error("blocked")) : Promise.resolve(this.saved);
  }
  saveScene(scene: Scene): Promise<void> {
    if (this.failSave) return Promise.reject(new Error("quota exceeded"));
    this.saves++;
    this.saved = scene;
    return Promise.resolve();
  }
  keepUnreadable(value: unknown): Promise<void> {
    this.unreadable = value;
    return Promise.resolve();
  }
  loadSession(): Promise<string | undefined> {
    return this.failLoad ? Promise.reject(new Error("blocked")) : Promise.resolve(this.session);
  }
  saveSession(lines: string): Promise<void> {
    if (this.failSave) return Promise.reject(new Error("quota exceeded"));
    this.session = lines;
    return Promise.resolve();
  }
}

const parse = () => Promise.resolve(new Object3D());
const bytes = () => new ArrayBuffer(4);
/** Lets promise chains that are already resolved run to their end. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

function sceneWithAsset(): Scene {
  return { ...tree({ a: null }), assets: { rock: { id: "rock", name: "rock.glb", type: "model", format: "glb", size: 4 } } };
}

describe("openProject", () => {
  it("starts from the starter scene on a first visit", async () => {
    const editor = await openProject(new FakeStorage(), parse);
    expect(editor.getState().scene).toEqual(starterScene());
    expect(editor.getState().notice).toBeUndefined();
  });

  it("opens the saved scene and loads its models", async () => {
    const storage = new FakeStorage();
    storage.saved = sceneWithAsset();
    await storage.put("rock", bytes());
    const editor = await openProject(storage, parse);
    await settle();
    expect(editor.getState().scene).toEqual(sceneWithAsset());
    expect(editor.library.template("rock")).toBeDefined();
    expect(editor.getState().notice).toBeUndefined();
  });

  it("deletes stored files that the saved scene no longer uses", async () => {
    const storage = new FakeStorage();
    storage.saved = sceneWithAsset();
    await storage.put("rock", bytes());
    await storage.put("removed-last-time", bytes());
    await openProject(storage, parse);
    await settle();
    expect(await storage.keys()).toEqual(["rock"]);
  });

  it("says so when a model's file has gone missing", async () => {
    const storage = new FakeStorage();
    storage.saved = sceneWithAsset();
    const editor = await openProject(storage, parse);
    await settle();
    expect(editor.getState().notice).toMatchObject({ kind: "error" });
    expect(editor.getState().notice!.text).toContain("rock.glb");
  });

  it("keeps a saved scene it cannot read, and the stored files, and starts a new scene", async () => {
    const storage = new FakeStorage();
    storage.saved = { version: 999, nonsense: true };
    await storage.put("rock", bytes());
    const editor = await openProject(storage, parse);
    await settle();
    expect(editor.getState().scene).toEqual(starterScene());
    expect(storage.unreadable).toEqual({ version: 999, nonsense: true });
    expect(await storage.keys()).toEqual(["rock"]);
    expect(editor.getState().notice?.kind).toBe("error");
  });

  it("still opens when storage cannot be read, or is not there at all", async () => {
    const storage = new FakeStorage();
    storage.failLoad = true;
    const blocked = await openProject(storage, parse);
    expect(blocked.getState().scene).toEqual(starterScene());
    expect(blocked.getState().notice?.kind).toBe("error");

    const without = await openProject(undefined, parse);
    expect(without.getState().scene).toEqual(starterScene());
    expect(without.getState().notice!.text).toContain("will not be saved");
  });
});

describe("autosave", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("saves once, a little after a burst of changes", async () => {
    const storage = new FakeStorage();
    const editor = await openProject(storage, parse);
    autosave(editor, storage, 500);
    editor.rename("box", "One");
    editor.rename("box", "Two");
    expect(storage.saves).toBe(0);

    await vi.advanceTimersByTimeAsync(500);
    expect(storage.saves).toBe(1);
    expect(storage.saved).toBe(editor.getState().scene);
  });

  it("keeps saving during a long run of changes instead of waiting for it to end", async () => {
    const storage = new FakeStorage();
    const editor = await openProject(storage, parse);
    autosave(editor, storage, 500);
    for (let i = 0; i < 10; i++) {
      editor.rename("box", `Name ${i}`);
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(storage.saves).toBeGreaterThanOrEqual(3);
  });

  it("does not save for changes that leave the scene alone", async () => {
    const storage = new FakeStorage();
    const editor = await openProject(storage, parse);
    autosave(editor, storage, 500);
    editor.select(["box"]);
    editor.setTool("rotate");
    await vi.advanceTimersByTimeAsync(1000);
    expect(storage.saves).toBe(0);
  });

  it("saves at once when flushed, and not again afterwards", async () => {
    const storage = new FakeStorage();
    const editor = await openProject(storage, parse);
    const saving = autosave(editor, storage, 500);
    editor.rename("box", "Crate");
    await saving.flush();
    expect(storage.saves).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(storage.saves).toBe(1);
  });

  it("reports a failure once, and saves again when storage recovers", async () => {
    const storage = new FakeStorage();
    const editor = await openProject(storage, parse);
    autosave(editor, storage, 500);
    storage.failSave = true;
    editor.rename("box", "One");
    await vi.advanceTimersByTimeAsync(500);
    const first = editor.getState().notice;
    expect(first?.kind).toBe("error");

    editor.rename("box", "Two");
    await vi.advanceTimersByTimeAsync(500);
    expect(editor.getState().notice).toBe(first);

    storage.failSave = false;
    editor.rename("box", "Three");
    await vi.advanceTimersByTimeAsync(500);
    expect(storage.saved).toBe(editor.getState().scene);
  });

  it("stops", async () => {
    const storage = new FakeStorage();
    const editor = await openProject(storage, parse);
    const saving = autosave(editor, storage, 500);
    editor.rename("box", "One");
    saving.stop();
    editor.rename("box", "Two");
    await vi.advanceTimersByTimeAsync(1000);
    expect(storage.saves).toBe(0);
  });
});
