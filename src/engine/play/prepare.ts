// Gets a scene ready to be played: works out the solid form of every body, lifts bodies out
// of the groups they sit in, and gathers the scripts. This runs in the editor, where the
// meshes are; the game itself (game.ts) is handed only the plain data made here.

import { Matrix4, Quaternion, Vector3, type BufferGeometry, type Mesh, type Object3D } from "three";
import type { ModelSource } from "../render/assets";
import { primitiveGeometry } from "../render/primitives";
import { allNodes, DEFAULT_GRAVITY, findAsset, findNode, type Scene, type SceneNode } from "../scene/doc";
import { toQuaternion, transformFromMatrix, worldMatrix } from "../scene/math";
import type { V3 } from "./math";
import type { BodySetup, ColliderSetup, EntitySetup, GameSetup } from "./setup";

export interface PreparedGame {
  readonly setup: GameSetup;
  /**
   * The scene as the game starts: the same objects, with every body moved to the top level
   * and placed in the scene's own space. This is what is drawn while the game is played.
   */
  readonly stage: Scene;
  /** The node the game is seen through, if the scene has a camera. */
  readonly camera: string | undefined;
}

export function prepareGame(scene: Scene, models: ModelSource): PreparedGame {
  const nodes = allNodes(scene);
  const staged: Record<string, SceneNode> = {};
  const roots: string[] = [];
  const entities: EntitySetup[] = [];
  const scripts: Record<string, { name: string; code: string }> = {};

  for (const node of nodes) {
    // A body lives in the scene's own space, whatever group it was built in. Its place among its siblings is kept.
    const lifted = node.body !== undefined && node.parent !== null;
    const matrix = node.body ? worldMatrix(scene, node.id) : undefined;
    const transform = lifted && matrix ? transformFromMatrix(matrix) : node.transform;
    const parent = lifted ? null : node.parent;
    const children = node.children.filter((id) => findNode(scene, id)?.body === undefined);
    staged[node.id] = lifted || children.length !== node.children.length ? { ...node, parent, children, transform } : node;
    if (parent === null) roots.push(node.id);

    for (const use of node.scripts ?? []) {
      const asset = findAsset(scene, use.asset);
      if (asset?.type === "script") scripts[asset.id] = { name: asset.name, code: asset.code };
    }
    const local = toQuaternion(transform.rotation);
    entities.push({
      id: node.id,
      name: node.name,
      parent,
      position: [...transform.position],
      rotation: [local.x, local.y, local.z, local.w],
      scale: [...transform.scale],
      visible: node.visible,
      ...(node.body && matrix && { body: bodyOf(scene, node, matrix, models) }),
      scripts: (node.scripts ?? []).map((use) => ({ asset: use.asset, props: { ...use.props } })),
    });
  }

  const camera = nodes.find((node) => node.camera && shown(scene, node));
  return {
    setup: { gravity: scene.environment.gravity ?? DEFAULT_GRAVITY, entities, scripts },
    stage: { ...scene, roots, nodes: staged },
    camera: camera?.id,
  };
}

/** The solid form of a body: one part for each thing drawn by the node or by what is inside it, up to the next body. */
function bodyOf(scene: Scene, node: SceneNode, world: Matrix4, models: ModelSource): BodySetup {
  const body = node.body!;
  // The physics engine has no notion of scale, so each part is worked out in the body's space with the scale already in it.
  const position = new Vector3();
  const rotation = new Quaternion();
  world.decompose(position, rotation, new Vector3());
  const toBody = new Matrix4().compose(position, rotation, new Vector3(1, 1, 1)).invert();

  const colliders: ColliderSetup[] = [];
  const visit = (current: SceneNode, top: boolean) => {
    if (!current.visible || (!top && current.body)) return;
    if (current.mesh) {
      const part = colliderOf(current, new Matrix4().multiplyMatrices(toBody, top ? world : worldMatrix(scene, current.id)), body, models);
      if (part) colliders.push(part);
    }
    for (const id of current.children) {
      const child = findNode(scene, id);
      if (child) visit(child, false);
    }
  };
  visit(node, true);
  return { type: body.type, friction: body.friction, bounce: body.bounce, sensor: body.sensor, lockRotation: body.lockRotation, colliders };
}

/** The solid form of what one node draws. `matrix` takes the node's own space to the body's. */
function colliderOf(node: SceneNode, matrix: Matrix4, body: NonNullable<SceneNode["body"]>, models: ModelSource): ColliderSetup | undefined {
  const mesh = node.mesh!;
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  matrix.decompose(position, rotation, scale);
  const size: V3 = [Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z)];

  if (mesh.type === "primitive") {
    if (mesh.shape === "box") return { shape: "box", half: [size[0] / 2, size[1] / 2, size[2] / 2], position: tuple(position), rotation: [rotation.x, rotation.y, rotation.z, rotation.w] };
    // A floor made from a plane is a slab whose top is where the plane is, so that nothing sinks into it or falls through.
    if (mesh.shape === "plane") {
      const down = new Vector3(0, -SLAB / 2, 0).applyQuaternion(rotation);
      return { shape: "box", half: [size[0] / 2, SLAB / 2, size[2] / 2], position: tuple(position.add(down)), rotation: [rotation.x, rotation.y, rotation.z, rotation.w] };
    }
    if (mesh.shape === "sphere" && Math.abs(size[0] - size[1]) < 1e-4 && Math.abs(size[1] - size[2]) < 1e-4) return { shape: "ball", radius: size[0] / 2, position: tuple(position) };
  }

  const points: number[] = [];
  const corner = new Vector3();
  const gather = (geometry: BufferGeometry, toBody: Matrix4) => {
    const positions = geometry.getAttribute("position");
    const index = geometry.getIndex();
    for (let i = 0; i < (index ? index.count : positions.count); i++) {
      corner.fromBufferAttribute(positions, index ? index.getX(i) : i).applyMatrix4(toBody);
      points.push(corner.x, corner.y, corner.z);
    }
  };
  if (mesh.type === "primitive") {
    gather(primitiveGeometry(mesh.shape), matrix);
  } else {
    const template = models.template(mesh.asset);
    if (!template) return undefined;
    template.updateMatrixWorld(true);
    template.traverse((object: Object3D) => {
      if ((object as Mesh).isMesh) gather((object as Mesh).geometry, new Matrix4().multiplyMatrices(matrix, object.matrixWorld));
    });
  }
  if (points.length < 12) return undefined;
  // Only something that never moves and is solid to the touch can keep its exact surface, dents and holes included.
  if (body.type === "static" && !body.sensor) return { shape: "mesh", positions: new Float32Array(points) };
  return { shape: "hull", points: new Float32Array(points) };
}

/** How thick a floor made from a plane is, downwards from its surface. */
const SLAB = 0.5;

function shown(scene: Scene, node: SceneNode): boolean {
  for (let current: SceneNode | undefined = node; current; current = current.parent === null ? undefined : findNode(scene, current.parent)) {
    if (!current.visible) return false;
  }
  return true;
}

function tuple(vector: Vector3): V3 {
  return [vector.x, vector.y, vector.z];
}
