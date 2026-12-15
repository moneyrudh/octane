import { describe, expect, it } from "vitest";
import { findAsset, findNode, sceneProblems } from "../../engine/scene/doc";
import { describeScene } from "./describe";
import { agentSetUp } from "./testing";

const PLAYER = `function update(dt) {
  self.velocity.x = input.x * props.speed;
  if (input.pressed("space") && self.grounded) self.velocity.y = 6;
}
function message(name, amount) { if (name === "coin") { game.hud("Coins", amount); game.win("Got it!"); } }`;
const COIN = `function collide(other) { if (other.name === "Box") { self.destroy(); other.send("coin", 1); } }`;

/** The starter scene made into a small game: the box is the player, on solid ground, with a coin to its right. */
async function gameSetUp() {
  const made = agentSetUp();
  const { call } = made;
  const player = await call("write_script", { name: "Player", code: PLAYER, attach_to: [{ id: "box", props: { speed: 4 } }] });
  const playerId = /script asset (\w+)/.exec(player.content)![1]!;
  const coin = await call("write_script", { name: "Coin", code: COIN });
  const coinId = /script asset (\w+)/.exec(coin.content)![1]!;
  await call("update_objects", { changes: [{ id: "ground", physics: "static" }, { id: "box", physics: "dynamic", lock_rotation: true, friction: 0 }] });
  await call("add_objects", { objects: [{ kind: "sphere", id: "coin", name: "Coin", position: [3, 0.5, 0], scale: [0.4, 0.4, 0.4], physics: "static", sensor: true, scripts: [{ asset: coinId }] }] });
  made.view.captured.length = 0;
  return { ...made, playerId, coinId };
}

describe("write_script", () => {
  it("makes a script asset and attaches it, as one undo step", async () => {
    const { editor, call, scene } = agentSetUp();
    const outcome = await call("write_script", { name: "Player", code: PLAYER, attach_to: [{ id: "box", props: { speed: 4 } }] });
    const asset = Object.values(scene().assets)[0]!;
    expect(asset).toMatchObject({ name: "Player", type: "script", code: PLAYER });
    expect(findNode(scene(), "box")?.scripts).toEqual([{ asset: asset.id, props: { speed: 4 } }]);
    expect(outcome.content).toBe(`Made the script asset ${asset.id} ("Player"). Run by 1 object: box.`);
    expect(sceneProblems(scene())).toEqual([]);
    expect(editor.history.entries.map((entry) => entry.label)).toEqual(["Add script Player"]);
    editor.undo();
    expect(scene().assets).toEqual({});
    expect(findNode(scene(), "box")?.scripts).toBeUndefined();
  });

  it("replaces a script for every object that runs it, and attaches without doubling", async () => {
    const { call, scene, playerId } = await gameSetUp();
    const outcome = await call("write_script", { name: "Player", asset: playerId, code: "function update() {}", attach_to: [{ id: "box", props: { speed: 9 } }, { id: "coin" }] });
    expect(outcome.content).toContain(`Replaced the script asset ${playerId}`);
    expect(findAsset(scene(), playerId)).toMatchObject({ code: "function update() {}" });
    expect(findNode(scene(), "box")?.scripts).toEqual([{ asset: playerId, props: { speed: 9 } }]);
    expect(findNode(scene(), "coin")?.scripts?.map((use) => use.asset)).toEqual([expect.any(String), playerId]);
  });

  it("refuses a script that does not parse, an unknown object and an unknown script, changing nothing", async () => {
    const { call, scene } = agentSetUp();
    const before = scene();
    const broken = await call("write_script", { name: "Bad", code: "function update( {" });
    const nowhere = await call("write_script", { name: "Ok", code: "let a = 1;", attach_to: [{ id: "nope" }] });
    const unknown = await call("write_script", { name: "Ok", code: "let a = 1;", asset: "nope" });
    expect(broken).toMatchObject({ isError: true, content: expect.stringContaining("does not parse: SyntaxError") as string });
    expect(nowhere).toMatchObject({ isError: true, content: expect.stringContaining('no object with the id "nope"') as string });
    expect(unknown).toMatchObject({ isError: true, content: expect.stringContaining("No scripts have been written yet") as string });
    expect(scene()).toBe(before);
  });

  it("reads a script back, and shows scripts and bodies in the scene description", async () => {
    const { call, scene, playerId, coinId } = await gameSetUp();
    expect((await call("get_script", { asset: playerId })).content).toBe(`Script asset ${playerId} ("Player"), run by box.\nIts code:\n${PLAYER}`);
    const text = describeScene(scene());
    expect(text).toContain(`physics=dynamic friction=0 lock_rotation scripts=[${playerId}{"speed":4}]`);
    expect(text).toContain(`physics=static sensor scripts=[${coinId}]`);
    expect(text).toContain(`Scripts (asset ids): ${playerId} (Player), ${coinId} (Coin)`);
  });
});

describe("physics, cameras and gravity through the object tools", () => {
  it("gives and takes away a body, keeping what was set before", async () => {
    const { call, scene } = agentSetUp();
    await call("update_objects", { changes: [{ id: "box", physics: "dynamic", bounce: 0.5 }] });
    expect(findNode(scene(), "box")?.body).toEqual({ type: "dynamic", friction: 0.6, bounce: 0.5, sensor: false, lockRotation: false });
    await call("update_objects", { changes: [{ id: "box", sensor: true }] });
    expect(findNode(scene(), "box")?.body).toMatchObject({ type: "dynamic", bounce: 0.5, sensor: true });
    await call("update_objects", { changes: [{ id: "box", physics: "none", scripts: [] }] });
    expect(findNode(scene(), "box")?.body).toBeUndefined();
  });

  it("refuses what makes no sense, and says what would", async () => {
    const { call } = agentSetUp();
    const noBody = await call("update_objects", { changes: [{ id: "box", bounce: 1 }] });
    const sun = await call("update_objects", { changes: [{ id: "sun", physics: "dynamic" }] });
    const fov = await call("update_objects", { changes: [{ id: "box", fov: 70 }] });
    const script = await call("update_objects", { changes: [{ id: "box", scripts: [{ asset: "nope" }] }] });
    expect(noBody.content).toContain("Give it one with `physics`");
    expect(sun.content).toContain("A sun draws nothing, so it cannot have a body");
    expect(fov.content).toContain("fov is for a camera, and this is a box");
    expect(script).toMatchObject({ isError: true, content: expect.stringContaining('runs the script "nope", which does not exist') as string });
  });

  it("adds a camera and sets gravity", async () => {
    const { editor, call, scene } = agentSetUp();
    await call("add_objects", { objects: [{ kind: "camera", position: [0, 4, 8], rotation: [-20, 0, 0], fov: 70 }] });
    await call("set_scene", { gravity: 3 });
    const camera = Object.values(scene().nodes).find((node) => node.camera)!;
    expect(camera).toMatchObject({ name: "Camera", camera: { fov: 70 } });
    expect(scene().environment.gravity).toBe(3);
    editor.undo();
    expect("gravity" in scene().environment).toBe(false);
    editor.redo();
    expect(describeScene(scene())).toContain("gravity=3");
    expect(describeScene(scene())).toContain('"Camera" camera pos=[0, 4, 8] rot=[-20, 0, 0] fov=70');
  });
});

describe("run_game", () => {
  it("plays the game with keys pressed, and reports what happened without changing the scene", async () => {
    const { editor, view, call, scene } = await gameSetUp();
    const before = scene();
    const entries = editor.history.entries.length;
    const outcome = await call("run_game", { seconds: 5, keys: [{ key: "D", at: 0.2, hold: 3 }] });

    expect(outcome.isError).toBe(false);
    expect(outcome.content).toContain("of the 5 asked for: it ended, when it was won.");
    expect(outcome.content).toContain("No mistakes in scripts.");
    expect(outcome.content).toContain("On screen at the end: Coins: 1.");
    expect(outcome.content).toContain('In the middle of the screen: "Got it!".');
    expect(outcome.content).toMatch(/- box "Box" from \[0, 0\.5, 0\] to \[2\.\d+, 0\.5, 0\]/);
    expect(outcome.content).toContain("Removed during the run: Coin.");
    // The end of the run was shown for the picture, and the scene put back afterwards.
    expect(outcome.images).toHaveLength(1);
    expect(view.captured).toEqual([{ views: ["corner"], ids: [] }]);
    expect(view.games[0]).toEqual({ camera: undefined });
    expect(view.games.at(-1)).toBeNull();
    expect(scene()).toBe(before);
    expect(editor.history.entries).toHaveLength(entries);
  });

  it("reports mistakes in scripts with their line, and says why nothing happens in an empty game", async () => {
    const { call } = agentSetUp();
    const empty = await call("run_game", {});
    expect(empty.content).toContain("Nothing moved.");
    expect(empty.content).toContain("No object has a body");
    expect(empty.content).toContain("No object runs a script.");

    await call("write_script", { name: "Oops", code: "function update() {\n  self.velocity.x = speed;\n}", attach_to: [{ id: "box" }] });
    await call("update_objects", { changes: [{ id: "box", physics: "dynamic" }] });
    const broken = await call("run_game", { seconds: 2 });
    expect(broken.content).toContain('- Oops on "Box", in update(): ReferenceError: speed is not defined (line 2)');
    expect(broken.content).toContain("Things fell a long way: nothing has a static body to land on.");
  });

  it("looks through the game's camera when there is one", async () => {
    const { view, call } = await gameSetUp();
    await call("add_objects", { objects: [{ kind: "camera", id: "cam", position: [0, 4, 8] }] });
    view.captured.length = 0;
    const outcome = await call("run_game", { seconds: 0.5 });
    expect(view.captured).toEqual([{ views: ["current", "corner"], ids: [] }]);
    expect(view.games[view.games.length - 2]).toEqual({ camera: "cam" });
    expect(outcome.content).toContain("through the game's camera, the whole scene from a corner");
  });
});
