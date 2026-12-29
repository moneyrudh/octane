// The agent's tools for models of its own making: shapes that the built-in ones cannot
// give. The agent writes a short program (see engine/model/program.ts); the editor runs it
// in a sandbox, builds the mesh, and keeps the program in the scene as an asset. To change
// a model the agent sends a new program, and every object that draws the model follows.
//
// A program is checked by building it before anything is added to the scene, so a program
// with a mistake changes nothing and the agent is told what to fix.

import { z } from "zod";
import { defineTool, type AnyTool, type ToolOutput } from "../../agent";
import type { BuiltModel } from "../../engine/model/build";
import type { Command } from "../../engine/scene/commands";
import { findAsset, findNode, IdSchema, makeNode, MAX_MODEL_CODE, newId, uniqueName, type Asset, type Scene, type Vec3 } from "../../engine/scene/doc";
import { round } from "../../engine/scene/math";
import type { Editor } from "../store";
import { describeNode } from "./describe";

// A fixed-length array and not a tuple: the JSON Schema of a tuple uses a keyword that
// several model providers reject.
const vec3 = (description: string) => z.array(z.number()).length(3).optional().describe(description);
const toVec3 = (value: number[]): Vec3 => [value[0]!, value[1]!, value[2]!];

const code = z.string().min(1).max(MAX_MODEL_CODE).describe("The whole program: the body of a JavaScript function that ends by returning one shape. See the system prompt for what it can call.");

/** The most objects a picture of a reworked model is framed on. */
const MAX_FRAMED = 8;

export function modelTools(editor: Editor): AnyTool[] {
  const sceneNow = () => editor.getState().scene;

  const createModel = defineTool({
    name: "create_model",
    description:
      "Builds a new model from a program you write and adds it to the scene as one object. Use it for anything the built-in shapes cannot make well: " +
      "curved, hollow, cut-out or tapering forms, and things with many repeated parts. For something a handful of boxes and cylinders would do, add_objects is quicker. " +
      "Answers with the model's size and pictures of it. If the program has a mistake, nothing is added and the answer says what to fix. " +
      "To place more copies of a model afterwards, use add_objects with kind \"model\" and its asset id.",
    input: z.strictObject({
      name: z.string().min(1).max(100).describe('What the model is, like "Mug". Shown in the Scene list and the Assets list.'),
      code,
      position: vec3("[x, y, z] of the model's origin. Left out, it stands on the ground where the user is looking."),
      rotation: vec3("[x, y, z] in degrees."),
      scale: vec3("[x, y, z]. Left out: [1, 1, 1], the size the program made it."),
      parent: IdSchema.optional().describe("The id of a group to put it inside. The position is then relative to the group."),
    }),
    run: async (input, { signal }) => {
      const model = await editor.library.build(input.code);
      signal.throwIfAborted();
      const scene = sceneNow();
      if (input.parent !== undefined && !findNode(scene, input.parent)) throw new Error(`There is no object with the id "${input.parent}" to put the model inside.`);

      const asset: Asset = { id: newId((id) => findAsset(scene, id) !== undefined || editor.library.template(id) !== undefined), name: input.name, type: "code", code: input.code };
      const scale = input.scale ? toVec3(input.scale) : ([1, 1, 1] as const);
      // A model that was built around its centre is lifted so that it stands on the ground.
      const lowest = model.stats.bounds.min[1];
      const [x, , z] = editor.spot();
      const position: Vec3 = input.position ? toVec3(input.position) : input.parent !== undefined ? [0, 0, 0] : [x, lowest < 0 ? round(-lowest * Math.abs(scale[1]), 4) : 0, z];
      const node = makeNode({
        id: newId((id) => findNode(scene, id) !== undefined),
        name: uniqueName(scene, input.name),
        transform: { position, rotation: input.rotation ? toVec3(input.rotation) : [0, 0, 0], scale },
        mesh: { type: "model", asset: asset.id },
      });

      editor.library.adopt(asset.id, asset.code, model);
      const commands: Command[] = [
        { type: "add_asset", asset },
        { type: "insert_nodes", nodes: [node], parent: input.parent ?? null },
      ];
      editor.executeForAgent({ type: "batch", commands }, { label: `Add ${node.name}`, select: [node.id] });
      editor.reveal([node.id]);
      return withPictures(editor, [node.id], [`Built ${JSON.stringify(input.name)} as the model asset ${asset.id} and added it to the scene:`, `- ${describeNode(node)}`, measure(model)]);
    },
  });

  const updateModel = defineTool({
    name: "update_model",
    description:
      "Replaces the program of a model you built, to fix or change its shape or colors. Send the whole new program. Every object that draws the model changes with it, " +
      "and keeps its place, rotation and scale. Answers with the new size and pictures. If the program has a mistake, the model stays as it was.",
    input: z.strictObject({
      asset: IdSchema.describe("The asset id of the model, from the editor state or from create_model."),
      code,
      name: z.string().min(1).max(100).optional().describe("A new name for the model. Left out, it keeps its name."),
    }),
    run: async (input, { signal }) => {
      const asset = builtAsset(sceneNow(), input.asset);
      if (asset.code === input.code && (input.name ?? asset.name) === asset.name) throw new Error("This is the program the model already has. Nothing was changed.");
      const model = await editor.library.build(input.code);
      signal.throwIfAborted();
      // The user may have removed the model while the new one was being built.
      builtAsset(sceneNow(), input.asset);

      editor.library.adopt(asset.id, input.code, model);
      const patch = { code: input.code, ...(input.name !== undefined && { name: input.name }) };
      editor.executeForAgent({ type: "update_asset", id: asset.id, patch }, { label: `Rework ${input.name ?? asset.name}` });
      const users = usersOf(sceneNow(), asset.id);
      const used = users.length === 0 ? "No object in the scene draws it yet. Place it with add_objects." : `Drawn by ${users.length === 1 ? "1 object" : `${users.length} objects`}: ${users.slice(0, 20).join(", ")}.`;
      return withPictures(editor, users.slice(0, MAX_FRAMED), [`Rebuilt the model asset ${asset.id} (${JSON.stringify(input.name ?? asset.name)}).`, measure(model), used]);
    },
  });

  const getModel = defineTool({
    name: "get_model",
    description: "Reads the program of a model you built, with its size. Use it before update_model when the program is not already in this conversation.",
    input: z.strictObject({ asset: IdSchema.describe("The asset id of the model.") }),
    run: ({ asset: id }) => {
      const scene = sceneNow();
      const asset = builtAsset(scene, id);
      const stats = editor.library.stats(id);
      const users = usersOf(scene, id);
      // Reading a program is the step before rewriting it: the objects it draws are the agent's from here.
      editor.holdAsset(id);
      return [
        `Model asset ${id} (${JSON.stringify(asset.name)}), drawn by ${users.length === 0 ? "no object" : users.join(", ")}.`,
        ...(stats ? [measure({ stats })] : []),
        "Its program:",
        asset.code,
      ].join("\n");
    },
  });

  return [createModel, updateModel, getModel];
}

function builtAsset(scene: Scene, id: string): Extract<Asset, { type: "code" }> {
  const asset = findAsset(scene, id);
  if (asset?.type === "code") return asset;
  if (asset) throw new Error(`"${asset.name}" is a file the user imported, not a model you built, so it has no program.`);
  const built = Object.values(scene.assets).filter((other) => other.type === "code");
  throw new Error(`There is no model with the asset id "${id}". ${built.length > 0 ? `The models you built are: ${built.map((other) => `${other.id} (${other.name})`).join(", ")}.` : "No models have been built yet. Make one with create_model."}`);
}

function usersOf(scene: Scene, assetId: string): string[] {
  return Object.values(scene.nodes).flatMap((node) => (node.mesh?.type === "model" && node.mesh.asset === assetId ? [node.id] : []));
}

/** The size of a model in one line, in the model's own space, before any scale of the object that draws it. */
function measure({ stats }: Pick<BuiltModel, "stats">): string {
  const { min, max } = stats.bounds;
  const span = (axis: number) => round(max[axis]! - min[axis]!, 3);
  return `Size: ${span(0)} wide (x), ${span(1)} tall (y), ${span(2)} deep (z). It reaches from [${min.join(", ")}] to [${max.join(", ")}] around its origin. ${stats.triangles} triangles.`;
}

/** The answer of a tool that built something: what it did, and pictures of the result where there is a 3D view to take them with. */
function withPictures(editor: Editor, ids: readonly string[], lines: string[]): ToolOutput {
  const shots = ids.length > 0 ? editor.capture(["corner", "front"], ids) : [];
  if (shots.length === 0) return lines.join("\n");
  return {
    text: [...lines, `Pictures of it, in this order: ${shots.map((shot) => shot.view).join(", ")}. "front" looks from +Z towards -Z with +X on the right. Check them, and fix the program with update_model if something is wrong.`].join("\n"),
    images: shots.map((shot) => ({ mediaType: shot.mediaType, data: shot.data })),
  };
}
