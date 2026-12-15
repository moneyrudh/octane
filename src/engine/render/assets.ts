// The models of a project, ready to draw. A scene document records that an asset exists;
// the Three.js objects made from it live here.
//
// An imported file is parsed from its bytes, which go to an `AssetStorage` so that a project
// survives a reload. A model made by a program is built from the program in the document,
// and built again whenever the program changes. Either way the result is kept as a
// template, and every node that uses the asset gets a clone that shares the template's
// geometry and materials.

import { Box3, type Material, type Mesh, type Object3D } from "three";
import type { BuiltModel, ModelStats } from "../model/build";
import type { ModelBuilder } from "../model/builder";
import type { Asset } from "../scene/doc";
import { builtObject, disposeBuilt } from "./built";

/** Where the bytes of imported files are kept. The editor uses IndexedDB; tests use memory. */
export interface AssetStorage {
  get(id: string): Promise<ArrayBuffer | undefined>;
  put(id: string, data: ArrayBuffer): Promise<void>;
  delete(id: string): Promise<void>;
  keys(): Promise<string[]>;
}

export class MemoryAssetStorage implements AssetStorage {
  private files = new Map<string, ArrayBuffer>();

  get(id: string): Promise<ArrayBuffer | undefined> {
    return Promise.resolve(this.files.get(id));
  }
  put(id: string, data: ArrayBuffer): Promise<void> {
    this.files.set(id, data);
    return Promise.resolve();
  }
  delete(id: string): Promise<void> {
    this.files.delete(id);
    return Promise.resolve();
  }
  keys(): Promise<string[]> {
    return Promise.resolve([...this.files.keys()]);
  }
}

/** What a scene view needs from the library: a model to clone, and news of models arriving. */
export interface ModelSource {
  template(id: string): Object3D | undefined;
  /** The listener is called with an asset's ID when its model becomes available or fails to load. */
  subscribe(listener: (id: string) => void): () => void;
}

export type ModelParser = (data: ArrayBuffer) => Promise<Object3D>;

export class AssetLibrary implements ModelSource {
  private templates = new Map<string, Object3D>();
  private errors = new Map<string, string>();
  private pending = new Set<string>();
  private listeners = new Set<(id: string) => void>();
  private changes = 0;
  /** For each model made by a program: the program its template was built from, and what came out. */
  private built = new Map<string, { code: string; stats: ModelStats }>();
  /** The program each such model should be showing, while that is still being built. */
  private wanted = new Map<string, string>();

  /** @param builder builds models from programs. Without one, such models cannot be shown. */
  constructor(
    private readonly storage: AssetStorage,
    private readonly parse: ModelParser = parseModel,
    private readonly builder?: ModelBuilder,
  ) {}

  template(id: string): Object3D | undefined {
    return this.templates.get(id);
  }

  /** Goes up whenever a model arrives or fails, so a user interface can tell when to look again. */
  get version(): number {
    return this.changes;
  }

  /** Why an asset could not be loaded, if it could not. */
  error(id: string): string | undefined {
    return this.errors.get(id);
  }

  /** The box around a loaded model, in the model's own space. */
  bounds(id: string): Box3 | undefined {
    const template = this.templates.get(id);
    return template ? new Box3().setFromObject(template) : undefined;
  }

  /**
   * Takes in a new file. The file is parsed before anything is stored, so a file that is not
   * a usable model throws here and leaves no trace.
   */
  async add(asset: Asset, data: ArrayBuffer): Promise<void> {
    const template = await this.parse(data);
    await this.storage.put(asset.id, data);
    this.templates.set(asset.id, template);
    this.errors.delete(asset.id);
    this.announce(asset.id);
  }

  /**
   * Builds a model from a program without keeping it. For checking a program before it goes
   * into the scene. Rejects with a `ModelError` that says what is wrong with the program.
   */
  build(code: string): Promise<BuiltModel> {
    if (!this.builder) return Promise.reject(new Error("Models cannot be built from programs here."));
    return this.builder(code);
  }

  /** Takes in a model that `build` made from `code`, as the one to draw for an asset. */
  adopt(id: string, code: string, model: BuiltModel): void {
    const old = this.built.has(id) ? this.templates.get(id) : undefined;
    this.templates.set(id, builtObject(model.solid));
    this.built.set(id, { code, stats: model.stats });
    this.wanted.delete(id);
    this.errors.delete(id);
    this.announce(id);
    // After the announcement, by which time every node has swapped to a clone of the new one.
    if (old) disposeBuilt(old);
  }

  /** The size of a model made by a program, once it is built. */
  stats(id: string): ModelStats | undefined {
    return this.built.get(id)?.stats;
  }

  /**
   * Starts loading any of these assets that is not ready yet: a file from storage, or a
   * program whose model has not been built or was built from an older program. Returns at
   * once; subscribers hear about each model as it arrives. Call it whenever the assets of
   * the scene change.
   */
  load(assets: Iterable<Asset>): void {
    for (const asset of assets) {
      // A script draws nothing, so there is nothing to make ready for it.
      if (asset.type === "script") continue;
      if (asset.type === "code") {
        if (this.built.get(asset.id)?.code === asset.code) this.wanted.delete(asset.id);
        else if (this.wanted.get(asset.id) !== asset.code) void this.rebuild(asset.id, asset.name, asset.code);
        continue;
      }
      if (this.templates.has(asset.id) || this.errors.has(asset.id) || this.pending.has(asset.id)) continue;
      this.pending.add(asset.id);
      void this.restore(asset);
    }
  }

  /** Deletes stored files that no asset in `keep` refers to. */
  async prune(keep: ReadonlySet<string>): Promise<void> {
    for (const id of await this.storage.keys()) {
      if (keep.has(id) || this.pending.has(id)) continue;
      await this.storage.delete(id);
      this.templates.delete(id);
    }
  }

  subscribe(listener: (id: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async restore(asset: Asset): Promise<void> {
    try {
      const data = await this.storage.get(asset.id);
      if (!data) throw new Error("its file is missing from this browser's storage");
      this.templates.set(asset.id, await this.parse(data));
    } catch (error) {
      this.errors.set(asset.id, `Could not load "${asset.name}": ${messageOf(error)}`);
    } finally {
      this.pending.delete(asset.id);
      this.announce(asset.id);
    }
  }

  private async rebuild(id: string, name: string, code: string): Promise<void> {
    this.wanted.set(id, code);
    let model: BuiltModel | undefined;
    let problem = "";
    try {
      model = await this.build(code);
    } catch (error) {
      problem = messageOf(error);
    }
    // The program may have changed again while this one was being built.
    if (this.wanted.get(id) !== code) return;
    if (model) return this.adopt(id, code, model);
    this.wanted.delete(id);
    this.errors.set(id, `Could not build "${name}": ${problem}`);
    this.announce(id);
  }

  private announce(id: string): void {
    this.changes++;
    for (const listener of this.listeners) listener(id);
  }
}

/** The formats `parseModel` reads, by file extension. */
export const MODEL_FORMATS = ["glb", "gltf"] as const;

export function modelFormat(fileName: string): (typeof MODEL_FORMATS)[number] | undefined {
  const extension = fileName.split(".").pop()?.toLowerCase();
  return MODEL_FORMATS.find((format) => format === extension);
}

/**
 * Parses a glTF model: a .glb file, or a .gltf file that carries its data inside itself. The
 * loader is fetched on first use, so the editor does not pay for it at start-up.
 */
export async function parseModel(data: ArrayBuffer): Promise<Object3D> {
  rejectExternalFiles(data);
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import("three/addons/loaders/GLTFLoader.js"),
    import("three/addons/libs/meshopt_decoder.module.js"),
  ]);
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);

  let model: Object3D;
  try {
    model = (await loader.parseAsync(data, "")).scene;
  } catch (error) {
    const message = messageOf(error);
    if (message.includes("DRACOLoader")) throw new Error("it uses Draco compression, which is not supported yet. Export it without Draco.", { cause: error });
    throw new Error(message.replace(/^THREE\.GLTFLoader: /, ""), { cause: error });
  }

  model.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    for (const material of [mesh.material].flat()) pushBack(material);
  });
  return model;
}

/**
 * Makes a surface draw very slightly behind where it is, so that lines drawn exactly on it
 * (selection outlines, the grid on a floor at height 0) are not half hidden by it.
 */
export function pushBack(material: Material): void {
  material.polygonOffset = true;
  material.polygonOffsetFactor = 1;
  material.polygonOffsetUnits = 1;
}

const GLB_MAGIC = 0x46546c67; // "glTF"

/** A .gltf file may point at .bin and image files beside it. A dropped file arrives alone, so say so. */
function rejectExternalFiles(data: ArrayBuffer): void {
  if (data.byteLength >= 4 && new DataView(data).getUint32(0, true) === GLB_MAGIC) return;
  let json: { buffers?: { uri?: string }[]; images?: { uri?: string }[] };
  try {
    json = JSON.parse(new TextDecoder().decode(data)) as typeof json;
  } catch {
    throw new Error("it is not a glTF model.");
  }
  const external = [...(json.buffers ?? []), ...(json.images ?? [])].some((file) => file.uri !== undefined && !file.uri.startsWith("data:"));
  if (external) throw new Error("it refers to separate files. Export it as a single .glb file instead.");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
