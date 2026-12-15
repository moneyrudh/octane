import { describe, expect, it } from "vitest";
import { makeBuilder } from "../model/builder";
import { runInNode } from "../model/sandbox.node";
import { AssetLibrary, MemoryAssetStorage } from "../render/assets";
import { DEFAULT_BODY, makeNode, parseScene, starterScene, type Scene, type SceneNode } from "../scene/doc";
import { inlineHost } from "./host.inline";
import { prepareGame } from "./prepare";

const library = () => new AssetLibrary(new MemoryAssetStorage(), undefined, makeBuilder(runInNode));
const withNodes = (scene: Scene, nodes: SceneNode[]): Scene => ({
  ...scene,
  roots: [...scene.roots, ...nodes.filter((node) => node.parent === null).map((node) => node.id)],
  nodes: { ...scene.nodes, ...Object.fromEntries(nodes.map((node) => [node.id, node])) },
});
const shape = (shape: "box" | "sphere" | "cylinder" | "plane") => ({ mesh: { type: "primitive", shape } as const });
const close = (actual: readonly number[], expected: readonly number[]) => actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index]!, 4));

describe("getting a scene ready to play", () => {
  it("gives each body a solid form that fits what it draws", () => {
    const scene = withNodes(starterScene(), [
      makeNode({ id: "crate", name: "Crate", ...shape("box"), body: DEFAULT_BODY, transform: { position: [1, 2, 3], rotation: [0, 90, 0], scale: [2, 1, 4] } }),
      makeNode({ id: "ball", name: "Ball", ...shape("sphere"), body: DEFAULT_BODY, transform: { position: [0, 5, 0], rotation: [0, 0, 0], scale: [3, 3, 3] } }),
      makeNode({ id: "egg", name: "Egg", ...shape("sphere"), body: DEFAULT_BODY, transform: { position: [0, 5, 0], rotation: [0, 0, 0], scale: [1, 2, 1] } }),
      makeNode({ id: "pillar", name: "Pillar", ...shape("cylinder"), body: { ...DEFAULT_BODY, type: "static" } }),
      makeNode({ id: "zone", name: "Zone", ...shape("cylinder"), body: { ...DEFAULT_BODY, type: "static", sensor: true } }),
    ]);
    const ground = { ...scene.nodes["ground"]!, body: { ...DEFAULT_BODY, type: "static" as const } };
    const { setup, stage } = prepareGame({ ...scene, nodes: { ...scene.nodes, ground } }, library());
    const body = (id: string) => setup.entities.find((entity) => entity.id === id)!.body!;

    // The scale is in the shape, and the body itself is placed and turned.
    expect(body("crate").colliders).toEqual([{ shape: "box", half: [1, 0.5, 2], position: [0, 0, 0], rotation: [0, 0, 0, 1] }]);
    close(setup.entities.find((entity) => entity.id === "crate")!.position, [1, 2, 3]);
    expect(body("ball").colliders).toEqual([{ shape: "ball", radius: 1.5, position: [0, 0, 0] }]);
    // A stretched sphere is no ball; a moving body gets the hull of its points, a fixed one keeps its exact surface.
    expect(body("egg").colliders[0]).toMatchObject({ shape: "hull" });
    expect(body("pillar").colliders[0]).toMatchObject({ shape: "mesh" });
    expect(body("zone").colliders[0]).toMatchObject({ shape: "hull" });
    // A floor made from a plane is a slab whose top is where the plane is.
    expect(body("ground").colliders).toEqual([{ shape: "box", half: [12, 0.25, 12], position: [0, -0.25, 0], rotation: [0, 0, 0, 1] }]);
    expect(setup.gravity).toBe(9.81);
    expect(stage.nodes["crate"]).toBe(scene.nodes["crate"]);
    expect(() => parseScene(stage)).not.toThrow();
  });

  it("makes one body of a group and what is inside it, and lifts a body out of the group it sits in", () => {
    const scene = withNodes(starterScene(), [
      makeNode({ id: "yard", name: "Yard", children: ["car", "sign"], transform: { position: [10, 0, 0], rotation: [0, 90, 0], scale: [1, 1, 1] } }),
      makeNode({ id: "car", name: "Car", parent: "yard", children: ["shell", "wheel", "trailer"], body: DEFAULT_BODY, transform: { position: [0, 1, -2], rotation: [0, 0, 0], scale: [2, 2, 2] } }),
      makeNode({ id: "shell", name: "Shell", parent: "car", ...shape("box"), transform: { position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 0.5, 2] } }),
      makeNode({ id: "wheel", name: "Wheel", parent: "car", ...shape("sphere"), visible: false }),
      makeNode({ id: "trailer", name: "Trailer", parent: "car", ...shape("box"), body: DEFAULT_BODY, transform: { position: [0, 0, 3], rotation: [0, 0, 0], scale: [1, 1, 1] } }),
      makeNode({ id: "sign", name: "Sign", parent: "yard", ...shape("box") }),
    ]);
    const { setup, stage } = prepareGame(scene, library());
    const entity = (id: string) => setup.entities.find((each) => each.id === id)!;

    // The car is at the top level, where it was in the scene: the yard is turned a quarter, so -2 along its Z is -2 along X.
    expect(entity("car").parent).toBeNull();
    close(entity("car").position, [8, 1, 0]);
    close(entity("car").scale, [2, 2, 2]);
    // Its shell is the only part: the hidden wheel is left out, and the trailer is a body of its own.
    expect(entity("car").body!.colliders).toHaveLength(1);
    expect(entity("car").body!.colliders[0]).toMatchObject({ shape: "box", half: [1, 0.5, 2] });
    close((entity("car").body!.colliders[0] as { position: number[] }).position, [0, 1, 0]);
    expect(entity("shell")).toMatchObject({ parent: "car", position: [0, 0.5, 0] });
    expect(entity("trailer").parent).toBeNull();
    close(entity("trailer").position, [14, 1, 0]);
    expect(entity("sign").parent).toBe("yard");

    expect(stage.roots).toEqual(["sun", "ground", "box", "yard", "car", "trailer"]);
    expect(stage.nodes["yard"]!.children).toEqual(["sign"]);
    expect(stage.nodes["car"]).toMatchObject({ parent: null, children: ["shell", "wheel"] });
    expect(() => parseScene(stage)).not.toThrow();
  });

  it("gathers the scripts that are used, and finds the camera", () => {
    const scene: Scene = {
      ...withNodes(starterScene(), [
        makeNode({ id: "hidden", name: "Hidden", visible: false, camera: { fov: 40 } }),
        makeNode({ id: "cam", name: "Cam", camera: { fov: 70 }, scripts: [{ asset: "follow", props: { height: 4 } }] }),
      ]),
      assets: { follow: { id: "follow", name: "Follow", type: "script", code: "let a = 1;" }, spare: { id: "spare", name: "Spare", type: "script", code: "let b = 2;" } },
    };
    const { setup, camera } = prepareGame(scene, library());
    expect(camera).toBe("cam");
    expect(setup.scripts).toEqual({ follow: { name: "Follow", code: "let a = 1;" } });
    expect(setup.entities.find((entity) => entity.id === "cam")!.scripts).toEqual([{ asset: "follow", props: { height: 4 } }]);
  });

  it("gives a model built by a program a solid form from its mesh, which things then land on", async () => {
    const models = library();
    const ramp = { id: "ramp", name: "Ramp", type: "code", code: "return extrude([[0, 0], [4, 0], [4, 2]], 2);" } as const;
    models.adopt("ramp", ramp.code, await models.build(ramp.code));
    const scene: Scene = {
      ...withNodes(starterScene(), [
        makeNode({ id: "slope", name: "Slope", mesh: { type: "model", asset: "ramp" }, body: { ...DEFAULT_BODY, type: "static" } }),
        makeNode({ id: "ball", name: "Ball", ...shape("sphere"), body: DEFAULT_BODY, transform: { position: [3, 4, 0], rotation: [0, 0, 0], scale: [0.5, 0.5, 0.5] } }),
      ]),
      assets: { ramp },
    };
    const { setup } = prepareGame(scene, models);
    expect(setup.entities.find((entity) => entity.id === "slope")!.body!.colliders[0]).toMatchObject({ shape: "mesh" });
    // The ball lands on the slope and rolls down it, towards -X.
    const report = await (await inlineHost(setup)).run(1.5, []);
    const ball = report.objects.find((object) => object.id === "ball")!;
    expect(ball.position[0]).toBeLessThan(2.5);
    expect(ball.position[1]).toBeGreaterThan(-0.5);
  });
});
