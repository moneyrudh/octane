// The move, rotate and scale handles in the editor viewport.
//
// The handles are Three.js's TransformControls, attached not to a scene object but to an
// invisible pivot. Dragging a handle moves the pivot; the gizmo works out what that means
// for each selected node and reports new transforms. It never changes a node itself: the
// editor turns the report into a command, the document changes, and the view follows. One
// node and many nodes go through the same path.

import { MathUtils, Matrix4, Object3D, Quaternion, Vector3, type Camera, type Scene as ThreeScene } from "three";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { findNode, topLevelOnly, type Scene, type Transform, type Vec3 } from "../scene/doc";
import { eulerNear, isInvertible, round, transformFromMatrix, worldMatrix } from "../scene/math";

export type GizmoMode = "translate" | "rotate" | "scale";
export type GizmoSpace = "world" | "local";

/** The parts of one node's transform that a drag has changed. */
export interface TransformEdit {
  readonly id: string;
  readonly transform: Partial<Transform>;
}

export interface GizmoEvents {
  onStart(): void;
  /** Called on every pointer move during a drag, with the new transforms for all the nodes being dragged. */
  onChange(edits: TransformEdit[]): void;
  onEnd(): void;
  /** The handles look different (hovered, moved); the viewport should draw again. */
  onRedraw(): void;
}

/** One node being dragged: where it was when the drag began. */
interface Grabbed {
  readonly id: string;
  readonly start: Transform;
  readonly world: Matrix4;
  readonly parentInverse: Matrix4;
  /** The rotation last reported, so the next one can stay close to it. */
  rotation: Vec3;
}

/** The steps a drag moves in while snapping is on: units, degrees, and a share of the object's size. */
export const SNAP = { translate: 0.5, rotateDegrees: 15, scale: 0.1 };
/** The same red and blue as the grid's axis lines, and the same three colors as X, Y and Z in the inspector. */
const AXIS_COLORS = { x: "#e5484d", y: "#2fa36b", z: "#3d8bfd", active: "#ffd166" };

export class TransformGizmo {
  private readonly controls: TransformControls;
  private readonly helper: Object3D;
  private readonly pivot = new Object3D();
  private scene: Scene | undefined;
  private targets: string[] = [];
  private mode: GizmoMode | null = "translate";
  private space: GizmoSpace = "world";
  private drag: { pivotInverse: Matrix4; grabbed: Grabbed[] } | undefined;

  constructor(
    camera: Camera,
    element: HTMLElement,
    private readonly threeScene: ThreeScene,
    private readonly events: GizmoEvents,
  ) {
    this.controls = new TransformControls(camera, element);
    this.controls.setColors(AXIS_COLORS.x, AXIS_COLORS.y, AXIS_COLORS.z, AXIS_COLORS.active);
    this.helper = this.controls.getHelper();
    this.threeScene.add(this.pivot, this.helper);

    this.controls.addEventListener("change", () => this.events.onRedraw());
    this.controls.addEventListener("dragging-changed", (event) => (event.value ? this.begin() : this.end()));
    this.controls.addEventListener("objectChange", () => this.report());
  }

  /** True while a handle is being dragged. */
  get dragging(): boolean {
    return this.drag !== undefined;
  }

  /** True while the pointer is over a handle, so a click there is not a click on the scene. */
  get hovering(): boolean {
    return this.controls.object !== undefined && this.controls.axis !== null;
  }

  /** `null` hides the handles. */
  setMode(mode: GizmoMode | null): void {
    if (mode === this.mode) return;
    this.mode = mode;
    if (mode) this.controls.setMode(mode);
    this.place();
  }

  setSpace(space: GizmoSpace): void {
    if (space === this.space) return;
    this.space = space;
    this.place();
  }

  setSnap(on: boolean): void {
    this.controls.setTranslationSnap(on ? SNAP.translate : null);
    this.controls.setRotationSnap(on ? MathUtils.degToRad(SNAP.rotateDegrees) : null);
    this.controls.setScaleSnap(on ? SNAP.scale : null);
  }

  /** Tells the gizmo the current document and which nodes the handles act on. */
  setTargets(scene: Scene, ids: readonly string[]): void {
    this.scene = scene;
    // In the middle of a drag the document changes on every frame because of the drag
    // itself. The pivot is the thing being dragged, so it must not be put back.
    if (this.drag) return;
    this.targets = topLevelOnly(scene, ids);
    this.place();
  }

  /** Hides the handles, for a picture of the scene alone. Call what it returns to put them back as they were. */
  hide(): () => void {
    const shown = this.helper.visible;
    this.helper.visible = false;
    return () => {
      this.helper.visible = shown;
    };
  }

  dispose(): void {
    this.controls.detach();
    this.controls.dispose();
    this.threeScene.remove(this.pivot, this.helper);
  }

  /** Puts the pivot, and so the handles, where the selection is. */
  private place(): void {
    const scene = this.scene;
    if (!scene || !this.mode || this.targets.length === 0) {
      if (this.controls.object) this.controls.detach();
      this.events.onRedraw();
      return;
    }

    const position = new Vector3();
    const quaternion = new Quaternion();
    const scale = new Vector3();
    const centre = new Vector3();
    for (const id of this.targets) {
      worldMatrix(scene, id).decompose(position, quaternion, scale);
      centre.add(position);
    }
    this.pivot.position.copy(centre.divideScalar(this.targets.length));
    // One node can be handled along its own axes. Scaling always is, or a rotated box would
    // be sheared instead of stretched. Several nodes share the scene's axes.
    const alone = this.targets.length === 1;
    const ownAxes = alone && (this.space === "local" || this.mode === "scale");
    if (ownAxes) this.pivot.quaternion.copy(quaternion);
    else this.pivot.quaternion.identity();
    this.pivot.scale.set(1, 1, 1);
    this.pivot.updateMatrixWorld(true);

    this.controls.setSpace(alone ? this.space : "world");
    if (this.controls.object !== this.pivot) this.controls.attach(this.pivot);
    this.events.onRedraw();
  }

  private begin(): void {
    const scene = this.scene;
    if (!scene) return;
    this.pivot.updateMatrix();
    const grabbed: Grabbed[] = [];
    for (const id of this.targets) {
      const node = findNode(scene, id);
      if (!node) continue;
      // Under a parent squashed flat there is no way back from where the handle is to a transform.
      const parent = worldMatrix(scene, node.parent);
      if (!isInvertible(parent)) continue;
      grabbed.push({
        id,
        start: node.transform,
        world: worldMatrix(scene, id),
        parentInverse: parent.invert(),
        rotation: node.transform.rotation,
      });
    }
    this.drag = { pivotInverse: this.pivot.matrix.clone().invert(), grabbed };
    this.events.onStart();
  }

  private report(): void {
    const { drag, mode } = this;
    if (!drag || !mode) return;
    this.pivot.updateMatrix();
    // How the pivot has moved since the drag began. Every grabbed node moves the same way.
    const moved = this.pivot.matrix.clone().multiply(drag.pivotInverse);
    const alone = drag.grabbed.length === 1;

    if (drag.grabbed.length === 0) return;
    const edits = drag.grabbed.map((node): TransformEdit => {
      if (mode === "scale" && alone) {
        // The pivot shares the node's axes, so its scale is simply how much to stretch each one.
        const [x, y, z] = node.start.scale;
        const scale: Vec3 = [round(x * this.pivot.scale.x, 4), round(y * this.pivot.scale.y, 4), round(z * this.pivot.scale.z, 4)];
        return { id: node.id, transform: { scale } };
      }
      const local = transformFromMatrix(node.parentInverse.clone().multiply(moved).multiply(node.world));
      if (mode === "translate") return { id: node.id, transform: { position: local.position } };
      if (mode === "rotate") {
        node.rotation = eulerNear(local.rotation, node.rotation);
        return { id: node.id, transform: alone ? { rotation: node.rotation } : { position: local.position, rotation: node.rotation } };
      }
      return { id: node.id, transform: { position: local.position, scale: local.scale } };
    });
    this.events.onChange(edits);
  }

  private end(): void {
    if (!this.drag) return;
    this.drag = undefined;
    this.events.onEnd();
    // The selection may have changed shape under the drag; line the handles up with it again.
    if (this.scene) this.setTargets(this.scene, this.targets);
  }
}
