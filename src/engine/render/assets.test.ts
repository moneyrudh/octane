import { describe, expect, it } from "vitest";
import { ModelError, type BuiltModel } from "../model/build";
import { makeBuilder } from "../model/builder";
import { runInNode } from "../model/sandbox.node";
import type { Asset } from "../scene/doc";
import { AssetLibrary, MemoryAssetStorage } from "./assets";

const mug = (code: string): Asset => ({ id: "mug", name: "Mug", type: "code", code });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("models made by programs", () => {
  it("builds each program once, and again only when the program changes", async () => {
    const built: string[] = [];
    const real = makeBuilder(runInNode);
    const library = new AssetLibrary(new MemoryAssetStorage(), undefined, (code) => {
      built.push(code);
      return real(code);
    });
    const heard: string[] = [];
    library.subscribe((id) => heard.push(id));

    library.load([mug("return box(1, 2, 3);")]);
    library.load([mug("return box(1, 2, 3);")]);
    await tick();
    expect(built).toEqual(["return box(1, 2, 3);"]);
    expect(heard).toEqual(["mug"]);
    expect(library.stats("mug")).toEqual({ triangles: 12, bounds: { min: [-0.5, -1, -1.5], max: [0.5, 1, 1.5] } });
    expect(library.bounds("mug")?.max.y).toBe(1);
    const first = library.template("mug");

    library.load([mug("return box(1, 2, 3);")]);
    await tick();
    expect(built).toHaveLength(1);

    library.load([mug("return box(4, 4, 4);")]);
    await tick();
    expect(built).toHaveLength(2);
    expect(library.template("mug")).not.toBe(first);
    expect(library.bounds("mug")?.max.y).toBe(2);
  });

  it("shows the newest program even if an older one finishes building last", async () => {
    const waiting = new Map<string, (model: BuiltModel) => void>();
    const library = new AssetLibrary(new MemoryAssetStorage(), undefined, (code) => new Promise((resolve) => waiting.set(code, resolve)));
    const real = makeBuilder(runInNode);
    library.load([mug("return box(1, 1, 1);")]);
    library.load([mug("return box(9, 9, 9);")]);
    waiting.get("return box(9, 9, 9);")!(await real("return box(9, 9, 9);"));
    await tick();
    waiting.get("return box(1, 1, 1);")!(await real("return box(1, 1, 1);"));
    await tick();
    expect(library.bounds("mug")?.max.x).toBe(4.5);
  });

  it("leaves scripts alone: they are not models", async () => {
    const library = new AssetLibrary(new MemoryAssetStorage());
    library.load([{ id: "coin", name: "Coin", type: "script", code: "function update() {}" }]);
    await tick();
    expect(library.error("coin")).toBeUndefined();
    expect(library.version).toBe(0);
  });

  it("reports a program that cannot be built, and one that there is nothing to build with", async () => {
    const broken = new AssetLibrary(new MemoryAssetStorage(), undefined, () => Promise.reject(new ModelError("b is not defined")));
    broken.load([mug("return b;")]);
    await tick();
    expect(broken.error("mug")).toBe('Could not build "Mug": b is not defined');
    expect(broken.template("mug")).toBeUndefined();

    const bare = new AssetLibrary(new MemoryAssetStorage());
    bare.load([mug("return box(1, 1, 1);")]);
    await tick();
    expect(bare.error("mug")).toContain("cannot be built from programs here");
  });
});
