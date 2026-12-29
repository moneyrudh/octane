// The editor's 3D view: a canvas that draws a scene document and lets the user orbit, click
// to select, and drag transform handles. It knows nothing about React or the editor's state.
// It is told what to show through `update`, and reports what the user did through events.
//
// Nothing is drawn unless something changed. An editor spends most of its life sitting
// still, and a canvas that redraws 60 times a second while idle keeps the fan running.

import { PCFShadowMap, PerspectiveCamera, type Box3, Plane, Raycaster, Scene as ThreeScene, Vector2, Vector3, WebGLRenderer, type Object3D } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Scene, Vec3 } from "../scene/doc";
import { round } from "../scene/math";
import type { ModelSource } from "./assets";
import { TransformGizmo, type GizmoMode, type GizmoSpace, type TransformEdit } from "./gizmo";
import { Grid } from "./grid";
import type { EffectStyle } from "./effects";
import type { Hold } from "./hold";
import { ChangeGlow } from "./glow";
import { SelectionOutline } from "./outline";
import { SceneView } from "./SceneView";
import { VIEW_DIRECTIONS, type Shot, type ViewName } from "./shots";

export interface ViewportEvents {
  /** The user clicked a node, or empty space (`null`). `extend` is true with Shift, Cmd or Ctrl held. */
  onPick(id: string | null, extend: boolean): void;
  onTransformStart(): void;
  onTransform(edits: TransformEdit[]): void;
  onTransformEnd(): void;
}

export interface ViewportState {
  readonly scene: Scene;
  readonly selection: readonly string[];
  /** Which transform handles to show. `null` shows none. */
  readonly mode: GizmoMode | null;
  readonly space: GizmoSpace;
  readonly snap: boolean;
  /** How the change that led to `scene` is shown. See effects.ts. Nothing is animated without it. */
  readonly effect?: EffectStyle;
  /** Nodes in `scene` that need no entrance, because they were already on screen as previews. */
  readonly skip?: ReadonlySet<string>;
  /** The nodes the agent holds, and which of them are previews that are not in the document yet. See hold.ts. */
  readonly held?: ReadonlyMap<string, Hold>;
}

/** A pointer that travels further than this between press and release was a drag, not a click. */
const CLICK_SLOP = 4;
const FLIGHT_MS = 260;
const GROUND = new Plane(new Vector3(0, 1, 0), 0);
/** The longer side of a picture taken for the agent, in pixels. Enough to judge shapes by, and cheap to send. */
const SHOT_SIZE = 768;

export class Viewport {
  private readonly renderer: WebGLRenderer;
  private readonly three = new ThreeScene();
  private readonly camera = new PerspectiveCamera(50, 1, 0.05, 4000);
  private readonly orbit: OrbitControls;
  private readonly view: SceneView;
  private readonly grid = new Grid();
  private readonly outline: SelectionOutline;
  private readonly glow: ChangeGlow;
  /** Whether the user has asked their system for less motion. */
  private readonly still = window.matchMedia("(prefers-reduced-motion: reduce)");
  private readonly gizmo: TransformGizmo;
  private readonly raycaster = new Raycaster();
  private readonly resizer: ResizeObserver;

  private state: ViewportState | undefined;
  private dirty = true;
  /** Whether an effect was still going on the last frame. */
  private changing = false;
  private frameRequest = 0;
  private press: { x: number; y: number; onHandle: boolean } | undefined;
  private flight: { started: number; fromEye: Vector3; toEye: Vector3; fromFocus: Vector3; toFocus: Vector3 } | undefined;
  /** Set while a game is shown in place of the editor's scene. */
  private stage: { scene: Scene; camera: string | undefined } | undefined;
  private readonly gameCamera = new PerspectiveCamera(55, 1, 0.05, 4000);

  /** Throws if the browser cannot give a WebGL context. */
  constructor(
    private readonly container: HTMLElement,
    models: ModelSource,
    private readonly events: ViewportEvents,
    accent = "#ff8a3d",
  ) {
    this.renderer = new WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    const canvas = this.renderer.domElement;
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;outline:none";
    container.append(canvas);

    this.camera.position.set(6.5, 4.8, 8.5);
    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.target.set(0, 0.5, 0);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.12;
    this.orbit.zoomToCursor = true;
    this.orbit.maxDistance = 1500;
    this.orbit.addEventListener("start", () => (this.flight = undefined));
    // The controls move the camera inside their own event handlers (a wheel zoom, most of
    // all), so by the next frame `update` reports nothing new. Redraw whenever they say so.
    this.orbit.addEventListener("change", () => this.invalidate());

    this.view = new SceneView(this.three, models, { helpers: true, accent });
    this.view.onChange = () => this.refreshOutline();
    this.three.add(this.grid);
    this.outline = new SelectionOutline(accent);
    this.glow = new ChangeGlow(accent);
    this.raycaster.params.Line.threshold = 0.05;

    this.gizmo = new TransformGizmo(this.camera, canvas, this.three, {
      onStart: () => {
        this.orbit.enabled = false;
        this.events.onTransformStart();
      },
      onChange: (edits) => this.events.onTransform(edits),
      onEnd: () => {
        this.orbit.enabled = true;
        this.events.onTransformEnd();
      },
      onRedraw: () => this.invalidate(),
    });

    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("contextmenu", preventDefault);

    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(container);
    this.resize();
    this.frameRequest = requestAnimationFrame(this.frame);
  }

  /** Shows this state. Cheap to call with a state that has not changed. */
  update(state: ViewportState): void {
    const previous = this.state;
    this.state = state;
    // While a game is shown the editor's scene waits; it is drawn again when the game leaves.
    if (this.stage) return;
    const sceneChanged = this.view.sync(state.scene, { style: state.effect ?? "none", still: this.still.matches, skip: state.skip });
    if (sceneChanged || state.held !== previous?.held) this.view.hold(state.held ?? NOTHING_HELD);
    if (sceneChanged || state.selection !== previous?.selection) this.refreshOutline();
    this.gizmo.setMode(state.mode);
    this.gizmo.setSpace(state.space);
    this.gizmo.setSnap(state.snap);
    if (sceneChanged || state.selection !== previous?.selection) this.gizmo.setTargets(state.scene, state.selection);
    this.invalidate();
  }

  /**
   * Shows a game in place of the editor's scene, or goes back to the editor with `null`.
   * `scene` is the game's own copy of the scene. It is drawn without the grid, the handles,
   * the selection and the markers, and through `camera` if the game has one; without one the
   * user's own view is kept, and can still be moved.
   */
  showGame(game: { scene: Scene; camera: string | undefined; fov: number } | null): void {
    const playing = game !== null;
    if (!playing && !this.stage) return;
    this.stage = game ? { scene: game.scene, camera: game.camera } : undefined;
    this.grid.visible = !playing;
    this.view.showAids(!playing);
    this.orbit.enabled = !game?.camera;
    // A game places the objects itself, so nothing may still be easing when it starts.
    this.view.settle();
    if (game) {
      this.gameCamera.fov = game.fov;
      this.view.sync(game.scene);
      this.outline.setMeshes([]);
      this.gizmo.setMode(null);
    } else if (this.state) {
      const state = this.state;
      this.view.sync(state.scene);
      // Objects the game moved that the document did not change are still where the game left them.
      this.view.unpose();
      this.gizmo.setMode(state.mode);
      this.gizmo.setTargets(state.scene, state.selection);
      this.refreshOutline();
    }
    this.invalidate();
  }

  /** Moves the objects of the game being shown. See `SceneView.pose`. */
  pose(ids: readonly string[], transforms: Float32Array): void {
    if (!this.stage) return;
    this.view.pose(ids, transforms);
    this.invalidate();
  }

  /** Flies the camera to frame these nodes, or the whole scene if none are given. */
  focus(ids: readonly string[] = []): void {
    const box = this.view.bounds(ids);
    if (box.isEmpty()) return;
    const centre = box.getCenter(new Vector3());
    const radius = Math.max(box.getSize(new Vector3()).length() / 2, 0.5);
    // Far enough back for a ball of that radius to fit the narrower side of the picture.
    const halfAngle = (Math.min(this.camera.fov, this.camera.fov * this.camera.aspect) * Math.PI) / 360;
    const distance = (radius / Math.sin(Math.min(halfAngle, Math.PI / 2 - 0.01))) * 1.15;
    const direction = this.camera.position.clone().sub(this.orbit.target).normalize();
    this.flight = {
      started: performance.now(),
      fromEye: this.camera.position.clone(),
      toEye: centre.clone().addScaledVector(direction, distance),
      fromFocus: this.orbit.target.clone(),
      toFocus: centre,
    };
    this.invalidate();
  }

  /** Does nothing if these nodes are already comfortably in view; otherwise flies to them. */
  reveal(ids: readonly string[]): void {
    const box = this.view.bounds(ids);
    if (box.isEmpty()) return;
    const centre = box.getCenter(new Vector3());
    const radius = Math.max(box.getSize(new Vector3()).length() / 2, 0.01);
    const distance = centre.distanceTo(this.camera.position);
    // How much of the picture's height the nodes take up: 1 would fill it top to bottom.
    const size = radius / (distance * Math.tan((this.camera.fov * Math.PI) / 360));
    const onScreen = centre.clone().project(this.camera);
    const inView = Math.abs(onScreen.x) < 0.9 && Math.abs(onScreen.y) < 0.9 && onScreen.z < 1;
    if (!inView || size > 0.9 || size < 0.03) this.focus(ids);
  }

  /** The point on the ground under a position on the screen, or under the centre of the view if the ground is not there. */
  groundPoint(clientX?: number, clientY?: number): Vec3 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const hit = new Vector3();
    if (clientX !== undefined && clientY !== undefined) {
      this.raycaster.setFromCamera(this.toScreen(clientX, clientY, rect), this.camera);
      const far = this.camera.position.distanceTo(this.orbit.target) * 6;
      if (this.raycaster.ray.intersectPlane(GROUND, hit) && hit.distanceTo(this.camera.position) < far) return [round(hit.x, 2), 0, round(hit.z, 2)];
    }
    return [round(this.orbit.target.x, 1), 0, round(this.orbit.target.z, 1)];
  }

  /**
   * Takes pictures of the scene for the agent: the user's own view ("current"), or the given
   * nodes framed from a named side (the whole scene if no nodes are given). The handles and
   * the selection outline are left out. The user's camera is not touched, and nothing of
   * this reaches the screen: the real view is drawn again before the browser shows a frame.
   */
  capture(views: readonly ViewName[], ids: readonly string[] = []): Shot[] {
    const canvas = this.renderer.domElement;
    if (canvas.width === 0 || canvas.height === 0) return [];
    const scale = Math.min(1, SHOT_SIZE / Math.max(canvas.width, canvas.height));
    const picture = document.createElement("canvas");
    picture.width = Math.max(1, Math.round(canvas.width * scale));
    picture.height = Math.max(1, Math.round(canvas.height * scale));
    const context = picture.getContext("2d");
    if (!context) return [];

    const box = this.view.bounds(ids);
    const showHandles = this.gizmo.hide();
    // The agent is shown the scene as the document has it, never an effect part-way through.
    const shots = this.view.atRest(() => views.map((view): Shot => {
      const { camera, target } = this.shotCamera(view, box);
      this.grid.follow(camera, target);
      this.renderer.render(this.three, camera);
      // The drawing buffer keeps its picture only until the browser next shows a frame, so it is copied out at once.
      context.drawImage(canvas, 0, 0, picture.width, picture.height);
      return {
        view,
        mediaType: "image/jpeg",
        data: picture.toDataURL("image/jpeg", 0.85).replace(/^data:[^,]*,/, ""),
        eye: [round(camera.position.x, 2), round(camera.position.y, 2), round(camera.position.z, 2)],
        target: [round(target.x, 2), round(target.y, 2), round(target.z, 2)],
      };
    }));
    showHandles();
    this.draw();
    return shots;
  }

  dispose(): void {
    cancelAnimationFrame(this.frameRequest);
    this.resizer.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointerdown", this.onPointerDown);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("contextmenu", preventDefault);
    this.gizmo.dispose();
    this.orbit.dispose();
    this.outline.dispose();
    this.glow.dispose();
    this.view.dispose();
    this.grid.dispose();
    this.renderer.dispose();
    // A browser allows only a handful of WebGL contexts at once. Give this one back now
    // instead of waiting for the garbage collector.
    this.renderer.forceContextLoss();
    canvas.remove();
  }

  // -------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------

  private invalidate(): void {
    this.dirty = true;
  }

  private frame = (now: number): void => {
    this.frameRequest = requestAnimationFrame(this.frame);
    const flying = this.fly(now);
    const orbiting = this.orbit.update();
    // The frame on which the last effect ends still has to be drawn: it is the one that puts things in their final place.
    const going = this.view.step(now);
    const changing = going || this.changing;
    this.changing = going;
    if (!this.dirty && !flying && !orbiting && !changing) return;
    this.draw();
  };

  private draw(): void {
    this.dirty = false;
    if (this.stage) {
      this.renderer.render(this.three, this.eye());
      return;
    }
    this.grid.follow(this.camera, this.orbit.target);
    this.renderer.render(this.three, this.camera);
    this.outline.render(this.renderer, this.three, this.camera);
    this.glow.render(this.renderer, this.three, this.camera, this.view.glowing());
  }

  /** The camera the picture is taken through: the game's, placed where its node is, or the user's own. */
  private eye(): PerspectiveCamera {
    const node = this.stage?.camera === undefined ? undefined : this.view.objectOf(this.stage.camera);
    if (!node) return this.camera;
    node.updateWorldMatrix(true, false);
    node.matrixWorld.decompose(this.gameCamera.position, this.gameCamera.quaternion, new Vector3());
    this.gameCamera.aspect = this.camera.aspect;
    this.gameCamera.updateProjectionMatrix();
    this.gameCamera.updateMatrixWorld();
    return this.gameCamera;
  }

  private resize(): void {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width === 0 || height === 0) return;
    const pixelRatio = Math.min(window.devicePixelRatio, 2);
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.outline.setSize(width, height, pixelRatio);
    this.glow.setSize(width, height, pixelRatio);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    // Resizing clears the canvas. Draw now, in the same frame, or the view flickers while a panel is dragged.
    this.draw();
  }

  private fly(now: number): boolean {
    const flight = this.flight;
    if (!flight) return false;
    const t = Math.min((now - flight.started) / FLIGHT_MS, 1);
    const eased = 1 - (1 - t) ** 3;
    this.camera.position.lerpVectors(flight.fromEye, flight.toEye, eased);
    this.orbit.target.lerpVectors(flight.fromFocus, flight.toFocus, eased);
    if (t === 1) this.flight = undefined;
    return true;
  }

  /** A camera for one picture: a copy of the user's, moved to the named side of `box` and far enough back to fit it. */
  private shotCamera(view: ViewName, box: Box3): { camera: PerspectiveCamera; target: Vector3 } {
    const camera = this.eye().clone();
    if (view === "current" || box.isEmpty()) return { camera, target: this.stage?.camera ? camera.position.clone().add(camera.getWorldDirection(new Vector3())) : this.orbit.target.clone() };

    const target = box.getCenter(new Vector3());
    const radius = Math.max(box.getSize(new Vector3()).length() / 2, 0.5);
    const halfAngle = (Math.min(camera.fov, camera.fov * camera.aspect) * Math.PI) / 360;
    const distance = (radius / Math.sin(Math.min(halfAngle, Math.PI / 2 - 0.01))) * 1.1;
    camera.position.copy(target).addScaledVector(new Vector3(...VIEW_DIRECTIONS[view]).normalize(), distance);
    // Straight down there is no "up" to keep level, so the far side (-Z) goes to the top of the picture.
    if (view === "top") camera.up.set(0, 0, -1);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    return { camera, target };
  }

  private refreshOutline(): void {
    this.outline.setMeshes(this.state ? this.view.meshesOf(this.state.selection) : []);
    this.invalidate();
  }

  // -------------------------------------------------------------------------
  // Clicking
  // -------------------------------------------------------------------------

  private onPointerDown = (event: PointerEvent): void => {
    this.press = event.button === 0 ? { x: event.clientX, y: event.clientY, onHandle: this.gizmo.hovering } : undefined;
  };

  private onPointerUp = (event: PointerEvent): void => {
    const press = this.press;
    this.press = undefined;
    // In a game a click is not a selection.
    if (!press || press.onHandle || event.button !== 0 || this.stage) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > CLICK_SLOP) return;
    this.events.onPick(this.nodeAt(event.clientX, event.clientY) ?? null, event.shiftKey || event.metaKey || event.ctrlKey);
  };

  private nodeAt(clientX: number, clientY: number): string | undefined {
    this.raycaster.setFromCamera(this.toScreen(clientX, clientY, this.renderer.domElement.getBoundingClientRect()), this.camera);
    for (const hit of this.raycaster.intersectObject(this.view.root, true)) {
      if (isShown(hit.object)) return this.view.nodeOf(hit.object);
    }
    return undefined;
  }

  /** From a position in the window to the -1..1 coordinates a raycaster wants. */
  private toScreen(clientX: number, clientY: number, rect: DOMRect): Vector2 {
    return new Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  }
}

const NOTHING_HELD: ReadonlyMap<string, Hold> = new Map();

/** A raycast also hits hidden objects; this tells whether the user can actually see one. */
function isShown(object: Object3D): boolean {
  for (let current: Object3D | null = object; current; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}

function preventDefault(event: Event): void {
  event.preventDefault();
}
