// Draws a scene document with Three.js. The document is the truth; the objects here are
// derived from it and can be thrown away and rebuilt at any time.
//
// `sync` is given the current document after every change. Documents are never edited in
// place, so a node that is the very same object as last time has not changed and is skipped.
// Only what differs is touched, which keeps a drag at 60 frames a second cheap.

import {
  AmbientLight,
  Box3,
  BoxGeometry,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  Group,
  Line,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OctahedronGeometry,
  PointLight,
  Vector3,
  type Material as ThreeMaterial,
  type Object3D,
  type Scene as ThreeScene,
} from "three";
import { clone as cloneModel } from "three/addons/utils/SkeletonUtils.js";
import { findNode, type Light, type Material, type Scene, type SceneNode } from "../scene/doc";
import { toQuaternion } from "../scene/math";
import { pushBack, type ModelSource } from "./assets";
import { ChangeEffects, poseOf, type EffectStyle, type Glow, type Pose } from "./effects";
import { HeldLook, type Hold } from "./hold";
import { primitiveGeometry } from "./primitives";

export interface SceneViewOptions {
  /** Draw editor aids: a marker for each light, and a box where a model is still loading. */
  helpers?: boolean;
  /** The time now, in milliseconds. For tests; the browser's clock otherwise. */
  clock?: () => number;
  /** The color of the light on what the agent holds. See hold.ts. */
  accent?: string;
}

/** How a change handed to `sync` is shown. See effects.ts. */
export interface SyncEffect {
  readonly style: EffectStyle;
  /** The user has asked their system for less motion. */
  readonly still?: boolean;
  /** Nodes that are shown as they are, with no effect: they were already on screen as previews. */
  readonly skip?: ReadonlySet<string>;
}

/** Everything drawn for one node. */
interface Entry {
  node: SceneNode;
  /** Carries the node's transform. The content, the light and the child nodes hang from it. */
  readonly holder: Group;
  content?: Object3D;
  material?: MeshStandardMaterial;
  light?: DirectionalLight | PointLight;
  helper?: Object3D;
}

const SHADOW_MAP_SIZE = 2048;

export class SceneView {
  /** The parent of everything drawn for the document. Raycast against this to pick nodes. */
  readonly root = new Group();
  /** Called when something changed without `sync` being called: a model finished loading. */
  onChange: (() => void) | undefined;

  private entries = new Map<string, Entry>();
  private synced: Scene | undefined;
  private readonly ambient = new AmbientLight();
  private readonly background = new Color();
  private readonly helpers: boolean;
  /** Whether the editor aids are shown right now. They are hidden while a game is played. */
  private aids = true;
  private readonly effects = new ChangeEffects();
  private readonly held: HeldLook;
  private still = false;
  private readonly clock: () => number;
  private readonly stopListening: () => void;

  constructor(
    private readonly target: ThreeScene,
    private readonly models: ModelSource,
    options: SceneViewOptions = {},
  ) {
    this.helpers = options.helpers ?? false;
    this.clock = options.clock ?? (() => performance.now());
    this.held = new HeldLook(options.accent ?? "#ff8a3d");
    this.root.name = "scene";
    target.add(this.root, this.ambient);
    target.background = this.background;
    this.stopListening = models.subscribe((assetId) => this.modelArrived(assetId));
  }

  /**
   * Brings the drawn objects in line with `scene`. Returns false if there was nothing to do.
   * With an `effect`, what was added grows in, what was removed shrinks away and what changed
   * eases over, all of which `step` then plays; without one everything is simply there.
   */
  sync(scene: Scene, effect: SyncEffect = { style: "none" }): boolean {
    const previous = this.synced;
    if (scene === previous) return false;
    this.synced = scene;
    this.still = effect.still ?? false;

    if (scene.environment !== previous?.environment) {
      this.background.set(scene.environment.background);
      this.ambient.color.set(scene.environment.ambient.color);
      this.ambient.intensity = scene.environment.ambient.intensity;
    }

    if (scene.nodes !== previous?.nodes) {
      const lively = effect.style !== "none";
      const gone: Entry[] = [];
      for (const [id, entry] of this.entries) {
        if (findNode(scene, id)) continue;
        gone.push(entry);
        this.entries.delete(id);
      }
      const created: Entry[] = [];
      const altered: { entry: Entry; before: Pose }[] = [];
      const changed: Entry[] = [];
      for (const node of Object.values(scene.nodes)) {
        let entry = this.entries.get(node.id);
        if (entry?.node === node) continue;
        if (entry) {
          // A node whose list of children is all that changed looks the same as before.
          if (lively && !effect.skip?.has(node.id) && !onlyChildrenDiffer(entry.node, node)) altered.push({ entry, before: poseOf(entry.holder, entry.material) });
          else this.effects.forget(entry.holder);
          this.update(entry, entry.node, node);
        } else {
          entry = this.create(node);
          this.entries.set(node.id, entry);
          created.push(entry);
        }
        changed.push(entry);
      }
      // Parents are set once every holder exists, because a child can come before its parent.
      for (const entry of changed) {
        const parent = entry.node.parent === null ? this.root : this.entries.get(entry.node.parent)!.holder;
        if (entry.holder.parent !== parent) parent.add(entry.holder);
      }
      // Shadows are fitted to the scene as the document has it, before any effect moves things.
      this.fitShadows();
      this.play(effect, gone, created, altered);
    }
    return true;
  }

  /** Starts the effects for one change. Only the top of a group that was added or removed moves; what is inside rides along. */
  private play(effect: SyncEffect, gone: Entry[], created: Entry[], altered: { entry: Entry; before: Pose }[]): void {
    const leaving = new Set(gone);
    const arriving = new Set(created);
    const parentIn = (entry: Entry, set: Set<Entry>): Entry | undefined => [...set].find((other) => other.node.id === entry.node.parent);
    const topsGone = gone.filter((entry) => !parentIn(entry, leaving));
    const topsCreated = created.filter((entry) => !parentIn(entry, arriving) && !effect.skip?.has(entry.node.id));
    const now = this.clock();
    const options = { style: effect.style, still: effect.still ?? false, count: topsGone.length + topsCreated.length + altered.length };

    for (const entry of gone) {
      // What is leaving can no longer be clicked on.
      delete entry.holder.userData.nodeId;
      if (!topsGone.includes(entry)) this.effects.forget(entry.holder);
    }
    for (const top of topsGone) {
      this.effects.leave(top.holder, now, options, () => {
        for (const entry of gone) if (entry === top || isBeneath(entry.holder, top.holder)) this.discard(entry);
      });
    }
    for (const { entry, before } of altered) this.effects.change(entry.holder, entry.material, before, now, options);
    topsCreated.forEach((entry, index) => this.effects.enter(entry.holder, entry.material, now, { ...options, index }));
  }

  /** Moves the effects on to `now`, the time of the frame about to be drawn. Returns whether any are still going. */
  step(now: number): boolean {
    const changing = this.effects.step(now);
    return this.held.step(now, this.still) || changing;
  }

  /**
   * Sets which nodes the agent holds: they are drawn with a line of light climbing them, and
   * the ones that are only previews are a little see-through. See hold.ts.
   */
  hold(ids: ReadonlyMap<string, Hold>): void {
    const holders = new Map<Object3D, Hold>();
    for (const [id, hold] of ids) {
      const holder = this.entries.get(id)?.holder;
      if (holder) holders.set(holder, hold);
    }
    this.held.set(holders, this.clock());
  }

  /** The glows around what just changed, for the frame being drawn. */
  glowing(): Glow[] {
    return this.effects.glowing();
  }

  /** Runs `work` with the scene drawn as the document has it, whatever effects are part-way through. */
  atRest<T>(work: () => T): T {
    return this.effects.atRest(() => this.held.atRest(work));
  }

  /** Finishes every effect at once. */
  settle(): void {
    this.effects.settle();
    this.held.settle();
  }

  /** The object that carries a node's transform, with the node's content and children beneath it. */
  objectOf(id: string): Object3D | undefined {
    return this.entries.get(id)?.holder;
  }

  /** The node an object belongs to: the nearest one at or above it. For turning a raycast hit into a node. */
  nodeOf(object: Object3D): string | undefined {
    for (let current: Object3D | null = object; current && current !== this.root; current = current.parent) {
      const id: unknown = current.userData.nodeId;
      if (typeof id === "string") return id;
    }
    return undefined;
  }

  /** Every mesh drawn for these nodes and the nodes beneath them. */
  meshesOf(ids: readonly string[]): Mesh[] {
    const meshes = new Set<Mesh>();
    for (const id of ids) {
      this.entries.get(id)?.holder.traverse((object) => {
        if ((object as Mesh).isMesh) meshes.add(object as Mesh);
      });
    }
    return [...meshes];
  }

  /** The box around these nodes in scene space, or around the whole scene if none are given. */
  bounds(ids: readonly string[] = []): Box3 {
    // Measured as the document has it: an object still growing in is framed at its full size.
    return this.effects.atRest(() => {
      this.root.updateMatrixWorld(true);
      const box = new Box3();
      const targets = ids.length > 0 ? ids.map((id) => this.entries.get(id)?.holder) : [this.root];
      for (const object of targets) {
        if (!object) continue;
        box.expandByObject(object);
        // A node with nothing to draw still has a position worth framing.
        if (object !== this.root) box.expandByPoint(object.getWorldPosition(new Vector3()));
      }
      return box;
    });
  }

  /** Shows or hides the editor aids: the markers of lights and cameras, and the boxes of models still loading. */
  showAids(shown: boolean): void {
    this.aids = shown;
    for (const entry of this.entries.values()) {
      if (entry.helper) entry.helper.visible = shown;
      if (entry.content instanceof LineSegments) entry.content.visible = shown;
    }
  }

  /**
   * Moves the drawn objects without touching the document: where a running game says they
   * are. `transforms` holds ten numbers for each ID: position, rotation as x, y, z, w, and scale.
   */
  pose(ids: readonly string[], transforms: Float32Array): void {
    this.effects.settle();
    ids.forEach((id, index) => {
      const holder = this.entries.get(id)?.holder;
      if (!holder) return;
      const at = index * 10;
      holder.position.fromArray(transforms, at);
      holder.quaternion.fromArray(transforms, at + 3);
      holder.scale.fromArray(transforms, at + 7);
    });
    this.fitShadows();
  }

  /** Puts every drawn object back where its node says it is, after `pose` moved them. */
  unpose(): void {
    this.effects.settle();
    for (const entry of this.entries.values()) this.place(entry, entry.node);
    this.fitShadows();
  }

  dispose(): void {
    this.stopListening();
    this.effects.settle();
    this.held.settle();
    for (const entry of this.entries.values()) this.discard(entry);
    this.entries.clear();
    this.target.remove(this.root, this.ambient);
    this.synced = undefined;
  }

  // -------------------------------------------------------------------------
  // One node
  // -------------------------------------------------------------------------

  private create(node: SceneNode): Entry {
    const holder = new Group();
    holder.userData.nodeId = node.id;
    const entry: Entry = { node, holder };
    this.place(entry, node);
    this.buildContent(entry, node);
    this.buildLight(entry, node);
    return entry;
  }

  private update(entry: Entry, before: SceneNode, node: SceneNode): void {
    entry.node = node;
    this.place(entry, node);

    if (node.mesh !== before.mesh) this.buildContent(entry, node);
    else if (node.material !== before.material && entry.material && node.material) paint(entry.material, node.material);

    if (node.light?.type !== before.light?.type || (node.camera === undefined) !== (before.camera === undefined)) this.buildLight(entry, node);
    else if (node.light && node.light !== before.light) this.tuneLight(entry, node.light);
  }

  private place(entry: Entry, node: SceneNode): void {
    const { holder } = entry;
    holder.name = node.name;
    holder.visible = node.visible;
    holder.position.set(...node.transform.position);
    toQuaternion(node.transform.rotation, holder.quaternion);
    holder.scale.set(...node.transform.scale);
  }

  private buildContent(entry: Entry, node: SceneNode): void {
    if (entry.content) entry.holder.remove(entry.content);
    entry.material?.dispose();
    entry.content = undefined;
    entry.material = undefined;
    if (!node.mesh) return;

    if (node.mesh.type === "primitive") {
      entry.material = new MeshStandardMaterial({ flatShading: true });
      pushBack(entry.material);
      // A plane has no thickness, so it is drawn from both sides.
      if (node.mesh.shape === "plane") entry.material.side = DoubleSide;
      if (node.material) paint(entry.material, node.material);
      const mesh = new Mesh(primitiveGeometry(node.mesh.shape), entry.material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      entry.content = mesh;
    } else {
      const template = this.models.template(node.mesh.asset);
      if (template) entry.content = cloneModel(template);
      else if (this.helpers) entry.content = new LineSegments(PLACEHOLDER_EDGES, PLACEHOLDER_MATERIAL);
    }
    if (entry.content instanceof LineSegments) entry.content.visible = this.aids;
    if (entry.content) entry.holder.add(entry.content);
  }

  private buildLight(entry: Entry, node: SceneNode): void {
    if (entry.light) {
      entry.holder.remove(entry.light);
      if (entry.light instanceof DirectionalLight) entry.holder.remove(entry.light.target);
      entry.light.dispose();
      entry.light = undefined;
    }
    if (entry.helper) {
      entry.holder.remove(entry.helper);
      disposeHelper(entry.helper);
      entry.helper = undefined;
    }
    if (!node.light) {
      // A camera draws nothing in the game, so in the editor it gets a marker to be seen and clicked by.
      if (node.camera && this.helpers) {
        entry.helper = cameraHelper();
        entry.helper.visible = this.aids;
        entry.holder.add(entry.helper);
      }
      return;
    }

    if (node.light.type === "directional") {
      // Three.js aims a directional light from its position at its target. With the target
      // one step along -Z, the light shines the way the node faces.
      const light = new DirectionalLight();
      light.target.position.set(0, 0, -1);
      light.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
      light.shadow.bias = -0.0004;
      light.shadow.normalBias = 0.03;
      entry.holder.add(light, light.target);
      entry.light = light;
    } else {
      const light = new PointLight();
      light.shadow.mapSize.set(SHADOW_MAP_SIZE / 2, SHADOW_MAP_SIZE / 2);
      light.shadow.bias = -0.002;
      entry.holder.add(light);
      entry.light = light;
    }
    if (this.helpers) {
      entry.helper = lightHelper(node.light.type);
      entry.helper.visible = this.aids;
      entry.holder.add(entry.helper);
    }
    this.tuneLight(entry, node.light);
  }

  private tuneLight(entry: Entry, light: Light): void {
    if (!entry.light) return;
    entry.light.color.set(light.color);
    entry.light.intensity = light.intensity;
    entry.light.castShadow = light.castShadow;
    entry.helper?.traverse((object) => {
      const material = (object as Mesh | Line).material as MeshBasicMaterial | LineBasicMaterial | undefined;
      material?.color.set(light.color);
    });
  }

  private discard(entry: Entry): void {
    this.effects.forget(entry.holder);
    entry.holder.removeFromParent();
    entry.material?.dispose();
    entry.light?.dispose();
    if (entry.helper) disposeHelper(entry.helper);
  }

  private modelArrived(assetId: string): void {
    let any = false;
    for (const entry of this.entries.values()) {
      if (entry.node.mesh?.type !== "model" || entry.node.mesh.asset !== assetId) continue;
      this.buildContent(entry, entry.node);
      any = true;
    }
    if (!any) return;
    this.fitShadows();
    this.onChange?.();
  }

  // -------------------------------------------------------------------------
  // Shadows
  // -------------------------------------------------------------------------

  /**
   * A directional light casts shadows through a box-shaped region. This sizes that region
   * to hold everything in the scene, wherever the light's node happens to be, so that moving
   * the sun's marker around never cuts shadows off.
   */
  private fitShadows(): void {
    const suns = [...this.entries.values()].flatMap((entry) => (entry.light instanceof DirectionalLight ? [entry.light] : []));
    if (suns.length === 0) return;

    this.root.updateMatrixWorld(true);
    const box = new Box3();
    for (const entry of this.entries.values()) {
      if (entry.content && !(entry.content instanceof LineSegments)) box.expandByObject(entry.content);
    }
    if (box.isEmpty()) return;

    for (const sun of suns) {
      const camera = sun.shadow.camera;
      camera.position.setFromMatrixPosition(sun.matrixWorld);
      camera.lookAt(new Vector3().setFromMatrixPosition(sun.target.matrixWorld));
      camera.updateMatrixWorld();
      const seen = box.clone().applyMatrix4(camera.matrixWorldInverse);
      const margin = 0.5;
      camera.left = seen.min.x - margin;
      camera.right = seen.max.x + margin;
      camera.bottom = seen.min.y - margin;
      camera.top = seen.max.y + margin;
      // The camera looks along -Z, so the nearest point has the largest z. A negative
      // `near` is fine here: it reaches behind the light's position.
      camera.near = -seen.max.z - margin;
      camera.far = -seen.min.z + margin;
      camera.updateProjectionMatrix();
    }
  }
}

function onlyChildrenDiffer(before: SceneNode, node: SceneNode): boolean {
  const keys = new Set([...Object.keys(before), ...Object.keys(node)]) as Set<keyof SceneNode>;
  return [...keys].every((key) => key === "children" || before[key] === node[key]);
}

function isBeneath(object: Object3D, ancestor: Object3D): boolean {
  for (let current = object.parent; current; current = current.parent) if (current === ancestor) return true;
  return false;
}

function paint(target: MeshStandardMaterial, material: Material): void {
  target.color.set(material.color);
  target.roughness = material.roughness;
  target.metalness = material.metalness;
}

// ---------------------------------------------------------------------------
// Editor aids
// ---------------------------------------------------------------------------

const PLACEHOLDER_EDGES = new EdgesGeometry(new BoxGeometry(1, 1, 1));
const PLACEHOLDER_MATERIAL = new LineBasicMaterial({ color: "#6b6e76" });
const MARKER_GEOMETRY = new OctahedronGeometry(0.2);
const CAMERA_BODY = new BoxGeometry(0.3, 0.24, 0.36);
const CAMERA_VIEW = new BufferGeometry().setFromPoints(
  [[-0.3, 0.2], [0.3, 0.2], [0.3, -0.2], [-0.3, -0.2]].flatMap(([x, y], i, corners) => {
    const [nextX, nextY] = corners[(i + 1) % 4]!;
    return [new Vector3(0, 0, -0.18), new Vector3(x, y, -0.7), new Vector3(x, y, -0.7), new Vector3(nextX, nextY, -0.7)];
  }),
);
const RAY_GEOMETRY = new BufferGeometry().setFromPoints([new Vector3(0, 0, 0), new Vector3(0, 0, -1)]);

/** A small marker, so that a light can be seen and clicked. A directional light also shows which way it shines. */
function lightHelper(type: Light["type"]): Object3D {
  const helper = new Group();
  helper.add(new Mesh(MARKER_GEOMETRY, new MeshBasicMaterial({ wireframe: true })));
  if (type === "directional") {
    const ray = new Line(RAY_GEOMETRY, new LineBasicMaterial());
    ray.raycast = () => {}; // a thin line is a poor thing to click on; the marker is the target
    helper.add(ray);
  }
  return helper;
}

/** A small box with a wire pyramid opening along -Z, the way the camera looks. */
function cameraHelper(): Object3D {
  const helper = new Group();
  const color = "#c9ccd3";
  helper.add(new Mesh(CAMERA_BODY, new MeshBasicMaterial({ color, wireframe: true })));
  const view = new LineSegments(CAMERA_VIEW, new LineBasicMaterial({ color }));
  view.raycast = () => {}; // the box is the thing to click on
  helper.add(view);
  return helper;
}

function disposeHelper(helper: Object3D): void {
  helper.traverse((object) => {
    const material = (object as Mesh).material as ThreeMaterial | undefined;
    material?.dispose();
  });
}
