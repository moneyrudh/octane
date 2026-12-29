// The agent's tools for making things happen: writing the scripts that objects run when
// the game is played, and playing the game to find out whether they work.
//
// A script is an asset in the scene, like a model's program, and objects attach it through
// update_objects. Running the game never changes the scene: the agent is told what moved,
// what the screen said and what went wrong, and decides what to fix.

import { z } from "zod";
import { defineTool, type AnyTool } from "../../agent";
import { MAX_RUN_SECONDS } from "../../engine/play/game";
import type { RunReport } from "../../engine/play/setup";
import type { Command } from "../../engine/scene/commands";
import { findAsset, findNode, IdSchema, MAX_SCRIPT_CODE, MAX_SCRIPTS, newId, usersOf, type Asset, type Scene } from "../../engine/scene/doc";
import type { Editor } from "../store";
import type { ToolHost } from "./tools";

/** The most objects one run reports on by name. */
const MAX_REPORTED = 30;

export function behaviourTools(editor: Editor, host: ToolHost): AnyTool[] {
  const sceneNow = () => editor.getState().scene;

  const writeScript = defineTool({
    name: "write_script",
    description:
      "Writes a game script: creates a new one, or with `asset` replaces the code of one that exists, for every object that runs it. " +
      "`attach_to` also adds it to objects, after any scripts they already run. See the system prompt for what a script can do. " +
      "A script that does not parse is refused, and nothing changes. Writing a script does not show that it works: play the game with run_game afterwards.",
    input: z.strictObject({
      name: z.string().min(1).max(100).describe('What the script is for, like "Player" or "Coin". Shown in the Assets list.'),
      code: z.string().min(1).max(MAX_SCRIPT_CODE).describe("The whole script."),
      asset: IdSchema.optional().describe("The asset id of the script to replace. Left out, a new script is made."),
      attach_to: z
        .array(z.strictObject({ id: IdSchema.describe("The object."), props: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional().describe("Settings for this object, which the script reads as `props`.") }))
        .max(100)
        .optional()
        .describe("Objects to attach the script to."),
    }),
    run: async (input, { signal }) => {
      const mistake = await host.play?.check(input.code);
      signal.throwIfAborted();
      if (mistake) throw new Error(`The script does not parse: ${mistake} Nothing was changed.`);

      const scene = sceneNow();
      const existing = input.asset === undefined ? undefined : scriptAsset(scene, input.asset);
      const asset: Asset = existing ? { ...existing, name: input.name, code: input.code } : { id: newId((id) => findAsset(scene, id) !== undefined), name: input.name, type: "script", code: input.code };
      const commands: Command[] = [existing ? { type: "update_asset", id: asset.id, patch: { name: input.name, code: input.code } } : { type: "add_asset", asset }];
      for (const { id, props } of input.attach_to ?? []) {
        const node = findNode(scene, id);
        if (!node) throw new Error(`There is no object with the id "${id}" to attach the script to. Nothing was changed.`);
        const others = (node.scripts ?? []).filter((use) => use.asset !== asset.id);
        if (others.length >= MAX_SCRIPTS) throw new Error(`"${node.name}" already runs ${MAX_SCRIPTS} scripts, which is the most an object can. Nothing was changed.`);
        commands.push({ type: "update_node", id, patch: { scripts: [...others, { asset: asset.id, props: props ?? {} }] } });
      }
      editor.executeForAgent({ type: "batch", commands }, { label: `${existing ? "Edit" : "Add"} script ${input.name}` });

      const users = usersOf(sceneNow(), asset.id);
      const run = users.length === 0 ? "No object runs it yet. Attach it with `attach_to` here, or with `scripts` in update_objects." : `Run by ${users.length === 1 ? "1 object" : `${users.length} objects`}: ${users.slice(0, 20).join(", ")}.`;
      return `${existing ? "Replaced" : "Made"} the script asset ${asset.id} (${JSON.stringify(input.name)}). ${run}`;
    },
  });

  const getScript = defineTool({
    name: "get_script",
    description: "Reads the code of a script. Use it before changing a script whose code is not already in this conversation.",
    input: z.strictObject({ asset: IdSchema.describe("The asset id of the script.") }),
    run: ({ asset: id }) => {
      const scene = sceneNow();
      const asset = scriptAsset(scene, id);
      const users = usersOf(scene, id);
      editor.holdAsset(id);
      return [`Script asset ${id} (${JSON.stringify(asset.name)}), run by ${users.length === 0 ? "no object" : users.join(", ")}.`, "Its code:", asset.code].join("\n");
    },
  });

  const runGame = defineTool({
    name: "run_game",
    description:
      "Plays the game for a few seconds with nobody watching, and reports what happened: mistakes in scripts, what the screen said, what moved and where to, what was made or removed, and whether the game was won or lost. " +
      "It ends with pictures of the last moment. `keys` presses keys at given times, to try the controls. The scene is not changed by a run. " +
      "Use it after writing or changing scripts or physics, and again after each fix.",
    input: z.strictObject({
      seconds: z.number().min(0.1).max(MAX_RUN_SECONDS).optional().describe("How long to play, in game time. Left out: 5. A run takes far less time than this to compute."),
      keys: z
        .array(
          z.strictObject({
            key: z.string().min(1).max(10).describe('"a" to "z", "0" to "9", "space", "enter", "shift", "left", "right", "up", "down".'),
            at: z.number().min(0).max(MAX_RUN_SECONDS).describe("When it goes down, in seconds from the start."),
            hold: z.number().min(0).max(MAX_RUN_SECONDS).optional().describe("How long it is held, in seconds. Left out, it is a tap."),
          }),
        )
        .max(100)
        .optional(),
    }),
    run: async ({ seconds = 5, keys = [] }, { signal }) => {
      if (!host.play) throw new Error("The game cannot be played here.");
      const scene = sceneNow();
      const { report, shots } = await host.play.test(seconds, keys.map((stroke) => ({ ...stroke, key: stroke.key.toLowerCase() })));
      signal.throwIfAborted();
      const text = describeRun(scene, report, seconds);
      if (shots.length === 0) return text;
      return {
        text: `${text}\nPictures of the last moment, in this order: ${shots.map((shot) => (shot.view === "current" ? "through the game's camera" : "the whole scene from a corner")).join(", ")}.`,
        images: shots.map((shot) => ({ mediaType: shot.mediaType, data: shot.data })),
      };
    },
  });

  return [writeScript, getScript, runGame];
}

function scriptAsset(scene: Scene, id: string): Extract<Asset, { type: "script" }> {
  const asset = findAsset(scene, id);
  if (asset?.type === "script") return asset;
  if (asset) throw new Error(`"${asset.name}" is a model, not a script.`);
  const scripts = Object.values(scene.assets).filter((other) => other.type === "script");
  throw new Error(`There is no script with the asset id "${id}". ${scripts.length > 0 ? `The scripts are: ${scripts.map((other) => `${other.id} (${other.name})`).join(", ")}.` : "No scripts have been written yet. Make one with write_script."}`);
}

/** What a run came to, as the agent reads it. */
export function describeRun(scene: Scene, report: RunReport, asked: number): string {
  const lines: string[] = [];
  const ended = report.state === "running" ? "" : `, when it was ${report.state}`;
  lines.push(`Played ${report.seconds} s of the game${report.seconds < asked - 0.05 ? ` of the ${asked} asked for: it ended${ended || " early"}` : ended}.`);

  if (report.problems.length > 0) {
    lines.push(`Mistakes in scripts (${report.problems.length}). Each stopped the function it was in for the rest of the run:`);
    for (const problem of report.problems) lines.push(`- ${problem.script} on ${JSON.stringify(problem.object)}, in ${problem.where === "start" ? "its top level" : `${problem.where}()`}: ${problem.message}`);
  } else {
    lines.push("No mistakes in scripts.");
  }

  if (report.hud.lines.length > 0) lines.push(`On screen at the end: ${report.hud.lines.map(([label, value]) => `${label}: ${value}`).join(", ")}.`);
  if (report.hud.message !== null) lines.push(`In the middle of the screen: ${JSON.stringify(report.hud.message)}.`);

  const moved = report.objects.filter((object) => object.moved);
  if (moved.length > 0) {
    lines.push(`Moved (${moved.length}):`);
    for (const object of moved.slice(0, MAX_REPORTED)) lines.push(`- ${object.id} ${JSON.stringify(object.name)} from [${object.from.join(", ")}] to [${object.position.join(", ")}]`);
    if (moved.length > MAX_REPORTED) lines.push(`- and ${moved.length - MAX_REPORTED} more`);
  } else {
    lines.push("Nothing moved.");
  }
  if (report.spawned.length > 0) lines.push(`Made during the run: ${counted(report.spawned)}.`);
  if (report.destroyed.length > 0) lines.push(`Removed during the run: ${counted(report.destroyed)}.`);
  if (report.logs.length > 0) lines.push("Log:", ...report.logs.slice(0, 40).map((line) => `- ${line}`));

  // The usual reasons for a game in which nothing happens, said outright.
  const nodes = Object.values(scene.nodes);
  if (!nodes.some((node) => node.body)) lines.push("No object has a body, so there was no physics: nothing falls or collides. Give objects `physics` with update_objects.");
  else if (!nodes.some((node) => node.body?.type === "static") && moved.some((object) => object.position[1] < object.from[1] - 5)) lines.push("Things fell a long way: nothing has a static body to land on. Give the ground `physics: \"static\"`.");
  if (!nodes.some((node) => node.scripts?.length)) lines.push("No object runs a script.");
  return lines.join("\n");
}

/** "Coin x2, Bullet": a list of names with the repeats counted. */
function counted(names: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, count]) => (count === 1 ? name : `${name} x${count}`)).join(", ");
}
