import { DirectionalLight, Group, LineSegments, Mesh, MeshStandardMaterial, PointLight, Scene as ThreeScene, Vector3, type Object3D } from "three";
import { describe, expect, it } from "vitest";
import { applyCommand, type Command } from "../scene/commands";
import { makeNode, starterScene, type Scene } from "../scene/doc";
import type { ModelSource } from "./assets";
import { SceneView } from "./SceneView";

/** A model library for tests: models are handed over by calling `arrive`. */
class FakeModels implements ModelSource {
  private templates = new Map<string, Object3D>();
  private listeners = new Set<(id: string) => void>();

  template(id: string): Object3D | undefined {
    return this.templates.get(id);
  }
  subscribe(listener: (id: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  arrive(id: string): void {
    const model = new Group();
    model.add(new Mesh(), new Mesh());
    this.templates.set(id, model);
    for (const listener of this.listeners) listener(id);
  }
  get listenerCount(): number {
    return this.listeners.size;
  }
}

function setUp(scene: Scene = starterScene(), helpers = false) {
  const three = new ThreeScene();
  const models = new FakeModels();
  const view = new SceneView(three, models, { helpers });
  view.sync(scene);
  return { three, models, view, scene };
}

function run(scene: Scene, ...commands: Command[]): Scene {
  return commands.reduce((current, command) => applyCommand(current, command).scene, scene);
}

function meshOf(view: SceneView, id: string): Mesh<never, MeshStandardMaterial> {
  return view.objectOf(id)!.children.find((child) => (child as Mesh).isMesh) as Mesh<never, MeshStandardMaterial>;
}

const MODEL_ASSET = { id: "tree", name: "tree.glb", type: "model", format: "glb", size: 10 } as const;

function withModel(scene: Scene): Scene {
  return run(
    scene,
    { type: "add_asset", asset: MODEL_ASSET },
    { type: "insert_nodes", nodes: [makeNode({ id: "m", name: "Tree", mesh: { type: "model", asset: "tree" } })], parent: null },
  );
}

describe("SceneView", () => {
  it("draws each node with its transform, material and place in the tree", () => {
    const scene = run(starterScene(), {
      type: "insert_nodes",
      nodes: [makeNode({ id: "kid", name: "Kid", transform: { position: [1, 2, 3], rotation: [0, 90, 0], scale: [2, 2, 2] }, mesh: { type: "primitive", shape: "sphere" } })],
      parent: "box",
    });
    const { view, three } = setUp(scene);

    const kid = view.objectOf("kid")!;
    expect(kid.parent).toBe(view.objectOf("box"));
    expect(view.objectOf("box")!.parent).toBe(view.root);
    expect(view.root.parent).toBe(three);
    expect(kid.position.toArray()).toEqual([1, 2, 3]);
    expect(kid.scale.toArray()).toEqual([2, 2, 2]);
    expect(new Vector3(0, 0, -1).applyQuaternion(kid.quaternion).x).toBeCloseTo(-1);
    expect(meshOf(view, "box").material.color.getHexString()).toBe("4f8fe6");
    expect(meshOf(view, "box").material.flatShading).toBe(true);
    expect(three.background).toMatchObject({ isColor: true });
  });

  it("does nothing when given the same document again", () => {
    const { view, scene } = setUp();
    expect(view.sync(scene)).toBe(false);
  });

  it("updates a moved or repainted node in place and leaves the others alone", () => {
    const { view, scene } = setUp();
    const box = view.objectOf("box")!;
    const boxMesh = meshOf(view, "box");
    const ground = view.objectOf("ground")!;

    const next = run(
      scene,
      { type: "update_node", id: "box", patch: { transform: { position: [3, 0.5, -1] }, name: "Crate", visible: false } },
      { type: "update_node", id: "box", patch: { material: { color: "#00ff00", roughness: 0.2, metalness: 1 } } },
    );
    expect(view.sync(next)).toBe(true);

    expect(view.objectOf("box")).toBe(box);
    expect(meshOf(view, "box")).toBe(boxMesh);
    expect(view.objectOf("ground")).toBe(ground);
    expect(box.position.toArray()).toEqual([3, 0.5, -1]);
    expect(box.name).toBe("Crate");
    expect(box.visible).toBe(false);
    expect(boxMesh.material.color.getHexString()).toBe("00ff00");
    expect(boxMesh.material.roughness).toBe(0.2);
    expect(boxMesh.material.metalness).toBe(1);
  });

  it("rebuilds the mesh when the shape changes and removes it with the component", () => {
    const { view, scene } = setUp();
    const before = meshOf(view, "box");

    const reshaped = run(scene, { type: "update_node", id: "box", patch: { mesh: { type: "primitive", shape: "cone" } } });
    view.sync(reshaped);
    expect(meshOf(view, "box")).not.toBe(before);
    expect(meshOf(view, "box").geometry).not.toBe(before.geometry);
    expect(view.objectOf("box")!.children.filter((child) => (child as Mesh).isMesh)).toHaveLength(1);

    view.sync(run(reshaped, { type: "update_node", id: "box", patch: { mesh: null } }));
    expect(meshOf(view, "box")).toBeUndefined();
  });

  it("follows nodes being added, moved in the tree and removed", () => {
    const { view, scene } = setUp();
    const moved = run(scene, { type: "move_node", id: "box", parent: "ground" });
    view.sync(moved);
    expect(view.objectOf("box")!.parent).toBe(view.objectOf("ground"));

    const removed = run(moved, { type: "remove_node", id: "ground" });
    view.sync(removed);
    expect(view.objectOf("ground")).toBeUndefined();
    expect(view.objectOf("box")).toBeUndefined();
    expect(view.root.children.map((child) => child.name)).toEqual(["Sun"]);

    // Undoing the removal brings both back, child under parent, whatever order they are stored in.
    view.sync(moved);
    expect(view.objectOf("box")!.parent).toBe(view.objectOf("ground"));
    expect(view.objectOf("ground")!.parent).toBe(view.root);
  });

  it("applies the environment", () => {
    const { view, three, scene } = setUp();
    view.sync(run(scene, { type: "update_scene", patch: { environment: { background: "#102030", ambient: { color: "#ff0000", intensity: 0.25 } } } }));
    expect((three.background as { getHexString(): string }).getHexString()).toBe("102030");
    const ambient = three.children.find((child) => child.type === "AmbientLight") as unknown as { intensity: number };
    expect(ambient.intensity).toBe(0.25);
  });

  it("makes a directional light shine the way its node faces, and fits its shadows to the scene", () => {
    const { view, scene } = setUp();
    const sun = view.objectOf("sun")!.children.find((child) => child instanceof DirectionalLight) as DirectionalLight;
    expect(sun.intensity).toBe(2.2);
    expect(sun.castShadow).toBe(true);
    expect(sun.target.parent).toBe(view.objectOf("sun"));
    expect(sun.target.position.toArray()).toEqual([0, 0, -1]);

    // Every corner of the ground (24 x 24) must be inside the region that casts shadows.
    const camera = sun.shadow.camera;
    for (const [x, z] of [[-12, -12], [12, -12], [-12, 12], [12, 12]] as const) {
      const seen = new Vector3(x, 0, z).applyMatrix4(camera.matrixWorldInverse);
      expect(seen.x).toBeGreaterThan(camera.left);
      expect(seen.x).toBeLessThan(camera.right);
      expect(seen.y).toBeGreaterThan(camera.bottom);
      expect(seen.y).toBeLessThan(camera.top);
      expect(-seen.z).toBeGreaterThan(camera.near);
      expect(-seen.z).toBeLessThan(camera.far);
    }

    // Still true with the sun's node moved somewhere unhelpful.
    view.sync(run(scene, { type: "update_node", id: "sun", patch: { transform: { position: [-40, 1, 0] } } }));
    const corner = new Vector3(12, 0, 12).applyMatrix4(camera.matrixWorldInverse);
    expect(-corner.z).toBeGreaterThan(camera.near);
    expect(-corner.z).toBeLessThan(camera.far);
  });

  it("tunes a light in place and rebuilds it when its type changes", () => {
    const { view, scene } = setUp();
    const lightOf = () => view.objectOf("sun")!.children.find((child) => child instanceof DirectionalLight || child instanceof PointLight) as DirectionalLight | PointLight;
    const sun = lightOf();

    const dimmed = run(scene, { type: "update_node", id: "sun", patch: { light: { type: "directional", color: "#0000ff", intensity: 1, castShadow: false } } });
    view.sync(dimmed);
    expect(lightOf()).toBe(sun);
    expect(sun.intensity).toBe(1);
    expect(sun.castShadow).toBe(false);
    expect(sun.color.getHexString()).toBe("0000ff");

    view.sync(run(dimmed, { type: "update_node", id: "sun", patch: { light: { type: "point", color: "#ffffff", intensity: 3, castShadow: false } } }));
    expect(lightOf()).toBeInstanceOf(PointLight);
    expect(view.objectOf("sun")!.children).toHaveLength(1);

    view.sync(run(dimmed, { type: "update_node", id: "sun", patch: { light: null } }));
    expect(view.objectOf("sun")!.children).toHaveLength(0);
  });

  it("draws light markers only as an editor aid", () => {
    expect(setUp(starterScene(), false).view.objectOf("sun")!.children).toHaveLength(2); // light + target
    expect(setUp(starterScene(), true).view.objectOf("sun")!.children).toHaveLength(3); // + marker
  });

  it("shows a model once it has loaded, with a placeholder until then", () => {
    const { view, models } = setUp(withModel(starterScene()), true);
    let changes = 0;
    view.onChange = () => changes++;

    expect(view.objectOf("m")!.children[0]).toBeInstanceOf(LineSegments);
    expect(view.meshesOf(["m"])).toHaveLength(0);

    models.arrive("someone-else");
    expect(changes).toBe(0);

    models.arrive("tree");
    expect(changes).toBe(1);
    expect(view.objectOf("m")!.children).toHaveLength(1);
    expect(view.meshesOf(["m"])).toHaveLength(2);
    // A clone, so two nodes using one asset do not share objects.
    expect(view.objectOf("m")!.children[0]).not.toBe(models.template("tree"));
  });

  it("draws nothing for a missing model when editor aids are off", () => {
    const { view } = setUp(withModel(starterScene()), false);
    expect(view.objectOf("m")!.children).toHaveLength(0);
  });

  it("answers which node an object belongs to, and which meshes belong to nodes", () => {
    const scene = run(starterScene(), { type: "move_node", id: "box", parent: "ground" });
    const { view } = setUp(scene, true);

    expect(view.nodeOf(meshOf(view, "box"))).toBe("box");
    expect(view.nodeOf(view.objectOf("sun")!.children.at(-1)!.children[0]!)).toBe("sun");
    expect(view.nodeOf(view.root)).toBeUndefined();

    // A parent's meshes include its children's, and nothing is counted twice.
    expect(view.meshesOf(["ground"])).toHaveLength(2);
    expect(view.meshesOf(["ground", "box"])).toHaveLength(2);
    expect(view.meshesOf(["nope"])).toHaveLength(0);
  });

  it("measures nodes in scene space", () => {
    const { view, scene } = setUp();
    const box = view.bounds(["box"]);
    expect(box.min.toArray()).toEqual([-0.5, 0, -0.5]);
    expect(box.max.toArray()).toEqual([0.5, 1, 0.5]);

    const everything = view.bounds();
    expect(everything.min.x).toBe(-12);
    expect(everything.max.z).toBe(12);

    // A node with nothing to draw is measured as a point.
    const withEmpty = run(scene, { type: "insert_nodes", nodes: [makeNode({ id: "e", name: "Empty", transform: { position: [5, 5, 5], rotation: [0, 0, 0], scale: [1, 1, 1] } })], parent: null });
    view.sync(withEmpty);
    expect(view.bounds(["e"]).getCenter(new Vector3()).toArray()).toEqual([5, 5, 5]);
    expect(view.bounds(["nope"]).isEmpty()).toBe(true);
  });

  it("removes everything it added when disposed", () => {
    const { view, three, models } = setUp();
    view.dispose();
    expect(three.children).toHaveLength(0);
    expect(models.listenerCount).toBe(0);
  });
});
