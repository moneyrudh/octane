import { Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { applyCommand } from "./commands";
import { makeNode, type Scene, type Transform } from "./doc";
import { eulerNear, localMatrix, reparentTransform, toQuaternion, round, transformFromMatrix, worldMatrix, worldPosition } from "./math";
import { tree } from "./testing";

function withTransforms(scene: Scene, transforms: Record<string, Partial<Transform>>): Scene {
  const nodes = { ...scene.nodes };
  for (const [id, transform] of Object.entries(transforms)) nodes[id] = { ...nodes[id]!, transform: { ...nodes[id]!.transform, ...transform } };
  return { ...scene, nodes };
}

describe("transform maths", () => {
  it("rotates in degrees, X then Y then Z", () => {
    const quarterTurn = localMatrix({ position: [0, 0, 0], rotation: [0, 90, 0], scale: [1, 1, 1] });
    const forward = new Vector3(0, 0, -1).applyMatrix4(quarterTurn);
    expect([round(forward.x, 6), round(forward.y, 6), round(forward.z, 6)]).toEqual([-1, 0, 0]);
  });

  it("round-trips a transform through a matrix", () => {
    const transform: Transform = { position: [1.5, -2, 3.25], rotation: [10, 20, 30], scale: [1, 2, 0.5] };
    expect(transformFromMatrix(localMatrix(transform))).toEqual(transform);
  });

  it("rounds away floating-point noise and never produces -0", () => {
    expect(round(1.4999999999999998, 4)).toBe(1.5);
    expect(Object.is(round(-0.00001, 4), 0)).toBe(true);
  });

  it("writes a rotation with the angles nearest to a reference", () => {
    // Splitting a 100 degree turn about Y gives (180, 80, 180). Near (0, 90, 0) it should read (0, 100, 0).
    const split = transformFromMatrix(localMatrix({ position: [0, 0, 0], rotation: [0, 100, 0], scale: [1, 1, 1] })).rotation;
    expect(split.map(Math.abs)).toEqual([180, 80, 180]);
    expect(eulerNear(split, [0, 90, 0])).toEqual([0, 100, 0]);
    // Past a full turn it keeps counting instead of wrapping.
    expect(eulerNear([0, 10, 0], [0, 355, 0])).toEqual([0, 370, 0]);
    expect(eulerNear([0, -170, 0], [0, 175, 0])).toEqual([0, 190, 0]);
    // Whatever it returns is the same orientation.
    for (const rotation of [[30, 100, -45], [200, 10, 5], [-90, 89, 300]] as const) {
      const near = eulerNear(transformFromMatrix(localMatrix({ position: [0, 0, 0], rotation, scale: [1, 1, 1] })).rotation, rotation);
      expect(Math.abs(toQuaternion(near).dot(toQuaternion(rotation)))).toBeCloseTo(1, 5);
      near.forEach((angle, i) => expect(angle).toBeCloseTo(rotation[i]!, 1));
    }
  });

  it("combines the transforms of a node's ancestors", () => {
    const scene = withTransforms(tree({ a: null, b: "a", c: "b" }), {
      a: { position: [10, 0, 0], rotation: [0, 90, 0] },
      b: { position: [0, 0, -2], scale: [2, 2, 2] },
      c: { position: [1, 0, 0] },
    });
    // b sits 2 in front of a, and a faces -X after its quarter turn.
    expect(worldPosition(scene, "b")).toEqual([8, 0, 0]);
    // c is 1 to b's right, doubled by b's scale; b's right is -Z after the turn.
    expect(worldPosition(scene, "c")).toEqual([8, 0, -2]);
    expect(worldMatrix(scene, null).elements).toEqual(worldMatrix(tree({}), null).elements);
  });

  it("keeps a node in place when it is given a new parent", () => {
    const scene = withTransforms(tree({ a: null, b: "a", c: null }), {
      a: { position: [4, 1, 0], rotation: [0, 45, 0], scale: [2, 2, 2] },
      b: { position: [1, 0, 1], rotation: [30, 0, 0] },
      c: { position: [-3, 0, 5], rotation: [0, -90, 0] },
    });
    const before = worldMatrix(scene, "b");

    for (const parent of ["c", null]) {
      const moved = applyCommand(scene, {
        type: "batch",
        commands: [
          { type: "move_node", id: "b", parent },
          { type: "update_node", id: "b", patch: { transform: reparentTransform(scene, "b", parent) } },
        ],
      }).scene;
      const after = worldMatrix(moved, "b");
      after.elements.forEach((value, i) => expect(value).toBeCloseTo(before.elements[i]!, 3));
    }
  });

  it("leaves a transform alone when the new parent is squashed flat", () => {
    const scene = withTransforms(tree({ a: null, b: null }), { a: { scale: [1, 0, 1] }, b: { position: [1, 2, 3] } });
    expect(reparentTransform(scene, "b", "a")).toEqual(scene.nodes.b!.transform);
  });

  it("gives a plain node an identity matrix", () => {
    const scene: Scene = { ...tree({}), roots: ["n"], nodes: { n: makeNode({ id: "n", name: "N" }) } };
    expect(transformFromMatrix(worldMatrix(scene, "n"))).toEqual({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  });
});
