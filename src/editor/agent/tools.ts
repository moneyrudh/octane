// The agent's tools in the editor: reading the scene, changing it, looking at it and asking
// the user. Every change is a command run through the editor's history, the same as an edit
// made by hand, so the user sees it at once and can undo it.
//
// One call may change many objects. It is applied as a whole or not at all, and is one undo
// step. Nothing here needs a browser except `look`, which says so when there is no 3D view.

import { z } from "zod";
import { defineTool, type AnyTool } from "../../agent";
import { primitiveBase } from "../../engine/render/primitives";
import { VIEW_NAMES, type ViewName } from "../../engine/render/shots";
import { applyCommand, type Command, type NodePatch } from "../../engine/scene/commands";
import {
  allNodes,
  BODY_TYPES,
  childrenOf,
  ColorSchema,
  copySubtree,
  DEFAULT_BODY,
  DEFAULT_CAMERA,
  DEFAULT_MATERIAL,
  findAsset,
  findNode,
  IdSchema,
  makeNode,
  MAX_SCRIPTS,
  newId,
  PRIMITIVE_SHAPES,
  topLevelOnly,
  uniqueName,
  type Body,
  type Material,
  type PrimitiveShape,
  type Scene,
  type SceneNode,
  type Vec3,
} from "../../engine/scene/doc";
import { reparentTransform, round } from "../../engine/scene/math";
import { FINISH_ORDER, FINISHES, LIGHT_COLORS, newMaterial } from "../palette";
import type { PlaySession } from "../play";
import type { Editor } from "../store";
import { WORDS } from "../words";
import { describeNodes, describeScene, kindOf } from "./describe";
import { behaviourTools } from "./behaviour";
import { modelTools } from "./models";

/** A question the agent puts to the user, with a few answers to pick from. */
export interface Question {
  readonly question: string;
  readonly options: readonly { readonly label: string; readonly description?: string }[];
  /** Whether the user may type an answer of their own instead of picking one. */
  readonly allowOther: boolean;
}

/** Shows a question to the user and resolves with their answer. */
export type AskFn = (question: Question, signal: AbortSignal) => Promise<string>;

export interface ToolHost {
  /** Left out where there is nobody to ask, as in an automated run. */
  ask?: AskFn;
  /** Plays the game for the agent. Left out where games cannot be played. */
  play?: Pick<PlaySession, "test" | "check">;
}

/** What `kind` an object can be. The shapes come first. */
export const KINDS = [...PRIMITIVE_SHAPES, "sun", "light", "group", "model", "camera"] as const;

// A fixed-length array and not a tuple: the JSON Schema of a tuple uses a keyword that
// several model providers reject.
const vec3 = (description: string) => z.array(z.number()).length(3).optional().describe(description);
const toVec3 = (value: number[]): Vec3 => [value[0]!, value[1]!, value[2]!];

const nameField = z.string().min(1).max(100).optional();

/** How an object looks. Which of these apply depends on its kind; the rest are refused with a reason. */
const lookFields = {
  color: ColorSchema.optional().describe('Six hex digits, like "#ff8800". The surface of a shape, or the light a sun or light gives off.'),
  finish: z.enum(FINISH_ORDER as [string, ...string[]]).optional().describe("The surface of a shape, by name. Sets roughness and metalness together."),
  roughness: z.number().min(0).max(1).optional().describe("For a shape. 0 is mirror-smooth, 1 is chalky. Only when no named finish fits."),
  metalness: z.number().min(0).max(1).optional().describe("For a shape. 0 or 1 in almost every case."),
  intensity: z.number().min(0).optional().describe("How bright a sun (about 2) or a light (about 12) is."),
  shadows: z.boolean().optional().describe("Whether a sun or a light casts shadows."),
};

/** How an object behaves when the game is played. Each is left as it is when not given. */
const playFields = {
  physics: z.enum(["none", ...BODY_TYPES]).optional().describe('Gives the object a body, so that it takes part in physics: "static" never moves, "dynamic" falls and collides, "kinematic" is moved by its script. "none" takes the body away.'),
  friction: z.number().min(0).max(2).optional().describe("For a body. 0 slides like ice, 1 grips. Left out: 0.6."),
  bounce: z.number().min(0).max(1).optional().describe("For a body. 0 lands dead, 1 bounces back as high as it fell. Left out: 0."),
  sensor: z.boolean().optional().describe("For a body. true lets things pass through it; it only reports what touches it."),
  lock_rotation: z.boolean().optional().describe("For a dynamic body. true keeps it upright, as a character should be."),
  scripts: z
    .array(z.strictObject({ asset: IdSchema.describe("The asset id of a script, from write_script."), props: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional().describe("Settings for this object, which the script reads as `props`.") }))
    .max(MAX_SCRIPTS)
    .optional()
    .describe("The scripts the object runs, as the whole list. An empty list takes them all away."),
  fov: z.number().min(10).max(120).optional().describe("For a camera: its vertical angle of view in degrees. Left out: 55."),
};

const AddSpec = z.strictObject({
  kind: z.enum(KINDS),
  id: IdSchema.optional().describe("Choose one only when a later object in this call names it as `parent`. Otherwise leave it out and one is made."),
  name: nameField.describe("Shown in the Scene list. Left out, it is named after its kind."),
  parent: IdSchema.optional().describe("The id of the group to put this inside: one already in the scene, or one from earlier in this call."),
  position: vec3("[x, y, z] of its centre, relative to its parent if it has one. Left out, a top-level object is put on the ground in the middle of the user's view, and an object inside a group at the group's origin."),
  rotation: vec3("[x, y, z] in degrees."),
  scale: vec3("[x, y, z]. A shape is 1 unit across at scale 1, so this is its size."),
  ...lookFields,
  ...playFields,
  asset: IdSchema.optional().describe('Only for kind "model": the asset id of a model you built or the user imported.'),
});

const ChangeSpec = z.strictObject({
  id: IdSchema,
  name: nameField,
  position: vec3("[x, y, z] of its centre, relative to its parent if it has one."),
  rotation: vec3("[x, y, z] in degrees."),
  scale: vec3("[x, y, z]."),
  visible: z.boolean().optional().describe("false hides it, and everything inside it."),
  shape: z.enum(PRIMITIVE_SHAPES).optional().describe("Turns a shape into another shape."),
  parent: IdSchema.nullable().optional().describe("Moves it inside this group, or to the top level with null. It stays where it is in the scene."),
  ...lookFields,
  ...playFields,
});

const CopySpec = z.strictObject({
  id: IdSchema.describe("The object to copy, with everything inside it."),
  name: nameField,
  position: vec3("Where the copy goes. Left out, it sits exactly on the original."),
  rotation: vec3("[x, y, z] in degrees."),
  scale: vec3("[x, y, z]."),
});

type AddSpec = z.infer<typeof AddSpec>;
type ChangeSpec = z.infer<typeof ChangeSpec>;
type Look = Pick<AddSpec, keyof typeof lookFields>;
type Play = Pick<AddSpec, keyof typeof playFields>;
type Writable<T> = { -readonly [K in keyof T]: T[K] };

const isShape = (kind: string): kind is PrimitiveShape => (PRIMITIVE_SHAPES as readonly string[]).includes(kind);
const isLight = (kind: string): kind is "sun" | "light" => kind === "sun" || kind === "light";

/** The tools the agent has in the editor. */
export function sceneTools(editor: Editor, host: ToolHost = {}): AnyTool[] {
  const sceneNow = () => editor.getState().scene;

  const getScene = defineTool({
    name: "get_scene",
    description:
      "Reads the scene as it is now: every object with its id, name, kind, position, rotation, scale and look. " +
      "The user's message already carries the scene as it was when they sent it, and each tool that changes the scene answers with what it changed, " +
      "so call this only to check the result of several changes, or with an id to read inside one group.",
    input: z.strictObject({ id: IdSchema.optional().describe("Read only this object and what is inside it.") }),
    run: ({ id }) => {
      const scene = sceneNow();
      if (id === undefined) return describeScene(scene);
      need(scene, id);
      // Reading one object closely is the step before changing it, so it is the agent's from here. Reading the whole scene holds nothing.
      editor.hold([id]);
      return describeNodes(scene, id);
    },
  });

  const addObjects = defineTool({
    name: "add_objects",
    description:
      "Adds objects to the scene: shapes (box, sphere, cylinder, cone, torus, plane), a sun, a light, a group to hold other objects, a camera for the game to be seen through, or another copy of a model that is already in the project. " +
      "Add everything you need in one call. To build something out of parts, add a group first with an id you choose, then its parts with that id as `parent`. " +
      "All of it is added, or none of it if one object is wrong. Answers with the objects as added, ids included.",
    input: z.strictObject({ objects: z.array(AddSpec).min(1).max(60) }),
    run: ({ objects }) => {
      // Objects that were shown while this call was being written go in as the very same
      // objects, so that what the user watched arrive is what they get. See preview.ts.
      const shown = editor.claimDraft(objects.map(previewKey));
      try {
        const spot = editor.spot();
        let scene = sceneNow();
        const commands: Command[] = [];
        const added = new Set<string>();
        const tops: string[] = [];
        objects.forEach((spec, index) =>
          each(`objects[${index}]`, () => {
            const command = shown?.[index] ?? addCommand(editor, scene, spec, spot);
            const node = command.nodes[0]!;
            scene = applyCommand(scene, command).scene;
            commands.push(command);
            if (spec.parent === undefined || !added.has(spec.parent)) tops.push(node.id);
            added.add(node.id);
          }),
        );
        // Selecting only what went in at the top level keeps the handles on the thing as a whole.
        const select = tops.filter((id) => findNode(scene, id)?.parent === null);
        editor.executeForAgent({ type: "batch", commands }, { label: `Add ${counted(scene, tops)}`, select: select.length > 0 ? select : tops });
        editor.reveal(tops);
        return [`Added ${plural(added.size, "object")}:`, ...tops.map((id) => describeNodes(scene, id))].join("\n");
      } finally {
        editor.settleClaim();
      }
    },
  });

  const updateObjects = defineTool({
    name: "update_objects",
    description:
      "Changes objects that are in the scene: name, position, rotation, scale, look, whether they are hidden, which group they are in, their body for physics and the scripts they run. " +
      "Give only the fields to change. Make every change you need in one call; all of them are applied, or none if one is wrong.",
    input: z.strictObject({ changes: z.array(ChangeSpec).min(1).max(100) }),
    run: ({ changes }) => {
      let scene = sceneNow();
      const commands: Command[] = [];
      changes.forEach((change, index) =>
        each(`changes[${index}] (${change.id})`, () => {
          for (const command of changeCommands(scene, change)) {
            scene = applyCommand(scene, command).scene;
            commands.push(command);
          }
        }),
      );
      const ids = [...new Set(changes.map((change) => change.id))];
      editor.executeForAgent({ type: "batch", commands }, { label: `Edit ${counted(scene, ids)}` });
      return [`Changed ${plural(ids.length, "object")}. They are now:`, ...ids.map((id) => `- ${describeLine(scene, id)}`)].join("\n");
    },
  });

  const removeObjects = defineTool({
    name: "remove_objects",
    description: "Removes objects from the scene, each with everything inside it. The user can undo it.",
    input: z.strictObject({ ids: z.array(IdSchema).min(1).max(200) }),
    run: ({ ids }) => {
      const scene = sceneNow();
      for (const id of ids) need(scene, id);
      const tops = topLevelOnly(scene, ids);
      editor.executeForAgent({ type: "batch", commands: tops.map((id): Command => ({ type: "remove_node", id })) }, { label: `Delete ${counted(scene, tops)}` });
      return `Removed ${plural(tops.length, "object")}.`;
    },
  });

  const duplicateObjects = defineTool({
    name: "duplicate_objects",
    description:
      "Copies objects, each with everything inside it, and puts every copy where you say. Use it to repeat something that is already built, " +
      "such as a tree or an imported model, instead of adding its parts again. Answers with the copies and their new ids.",
    input: z.strictObject({ copies: z.array(CopySpec).min(1).max(60) }),
    run: ({ copies }) => {
      let scene = sceneNow();
      const commands: Command[] = [];
      const made: string[] = [];
      copies.forEach((copy, index) =>
        each(`copies[${index}] (${copy.id})`, () => {
          const original = need(scene, copy.id);
          const [top, ...rest] = copySubtree(scene, copy.id);
          const transform = {
            position: copy.position ? toVec3(copy.position) : top!.transform.position,
            rotation: copy.rotation ? toVec3(copy.rotation) : top!.transform.rotation,
            scale: copy.scale ? toVec3(copy.scale) : top!.transform.scale,
          };
          const nodes = [{ ...top!, name: copy.name ?? top!.name, transform }, ...rest];
          const command: Command = { type: "insert_nodes", nodes, parent: original.parent, index: childrenOf(scene, original.parent).indexOf(copy.id) + 1 };
          scene = applyCommand(scene, command).scene;
          commands.push(command);
          made.push(top!.id);
        }),
      );
      editor.executeForAgent({ type: "batch", commands }, { label: `Duplicate ${counted(scene, made)}`, select: made });
      editor.reveal(made);
      return [`Made ${plural(made.length, "copy", "copies")}:`, ...made.map((id) => describeNodes(scene, id))].join("\n");
    },
  });

  const setScene = defineTool({
    name: "set_scene",
    description: "Changes the scene as a whole: its name, the background color behind everything, the ambient light that reaches every surface, and the gravity of the game. Give only the fields to change.",
    input: z.strictObject({
      name: nameField,
      background: ColorSchema.optional().describe('The color of the sky behind the scene, like "#1b1d22".'),
      ambient_color: ColorSchema.optional(),
      ambient_intensity: z.number().min(0).optional().describe("About 0.9 by day. Lower it for dusk or night."),
      gravity: z.number().min(0).max(100).optional().describe("How hard things are pulled down when the game is played. 9.81 is Earth's; 0 is space."),
    }),
    run: (input) => {
      const { ambient } = sceneNow().environment;
      const environment = {
        ...(input.background !== undefined && { background: input.background.toLowerCase() }),
        ...((input.ambient_color !== undefined || input.ambient_intensity !== undefined) && {
          ambient: { color: (input.ambient_color ?? ambient.color).toLowerCase(), intensity: input.ambient_intensity ?? ambient.intensity },
        }),
        ...(input.gravity !== undefined && { gravity: input.gravity }),
      };
      const patch = { ...(input.name !== undefined && { name: input.name }), ...(Object.keys(environment).length > 0 && { environment }) };
      if (Object.keys(patch).length === 0) throw new Error("Nothing to change: give at least one field.");
      editor.executeForAgent({ type: "update_scene", patch }, { label: "Edit scene" });
      return describeScene(sceneNow()).split("\n")[0]!;
    },
  });

  const look = defineTool({
    name: "look",
    description:
      "Takes pictures of the scene so you can see it. Use it after building or reshaping something, to check that it looks right: " +
      "parts touching, nothing floating or sunk into the ground, sizes and colors as intended. Ask for up to four views in one call. " +
      '"current" is exactly what the user sees. The other views frame the objects in `focus` from that side: "front" looks from +Z towards -Z with +X on the right, and "corner" looks down from the front right.',
    input: z.strictObject({
      views: z.array(z.enum(VIEW_NAMES)).min(1).max(4).optional().describe('Left out: ["corner"].'),
      focus: z.array(IdSchema).max(50).optional().describe("The objects to frame. Left out: everything in the scene except flat ground."),
    }),
    run: ({ views: asked, focus }) => {
      const views: readonly ViewName[] = asked ?? ["corner"];
      const scene = sceneNow();
      for (const id of focus ?? []) need(scene, id);
      const ids = focus?.length ? focus : subjects(scene);
      const shots = editor.capture(views, ids);
      if (shots.length === 0) throw new Error("There is no 3D view to take a picture with here. Check positions and sizes with get_scene instead.");
      const framed = views.every((view) => view === "current") ? "the user's own view" : ids.length > 0 ? ids.join(", ") : "the whole scene";
      return {
        text: [
          `${plural(shots.length, "picture")}, in this order:`,
          ...shots.map((shot, index) => `${index + 1}. ${shot.view}: camera at [${shot.eye.join(", ")}] looking at [${shot.target.join(", ")}]${shot.view === "top" ? ", with -Z at the top of the picture" : ""}`),
          `Framed on: ${framed}.`,
          "The grid, the red (X) and blue (Z) lines on the ground and the small wire markers at lights are aids of the editor, not part of the scene.",
        ].join("\n"),
        images: shots.map((shot) => ({ mediaType: shot.mediaType, data: shot.data })),
      };
    },
  });

  const askUser = defineTool({
    name: "ask_user",
    description:
      "Asks the user one question and waits for the answer. Use it when a request could mean quite different things and a wrong guess would waste real work, " +
      "or for a choice that is a matter of taste. Do not ask about details you can decide sensibly yourself. Give two to four short answers to pick from.",
    input: z.strictObject({
      question: z.string().min(1).max(300),
      options: z
        .array(z.strictObject({ label: z.string().min(1).max(60), description: z.string().max(160).optional().describe("One line on what picking it means, if the label alone is not clear.") }))
        .min(2)
        .max(4),
      allow_other: z.boolean().optional().describe("Whether the user may type their own answer. Left out: true."),
    }),
    run: async ({ question, options, allow_other }, { signal }) => {
      if (!host.ask) throw new Error("There is nobody to ask here. Make a sensible choice yourself and say what you chose.");
      const answer = await host.ask({ question, options, allowOther: allow_other ?? true }, signal);
      return `The user answered: ${JSON.stringify(answer)}`;
    },
  });

  return [getScene, addObjects, updateObjects, removeObjects, duplicateObjects, setScene, ...modelTools(editor), ...behaviourTools(editor, host), look, askUser];
}

// ---------------------------------------------------------------------------
// Building the commands
// ---------------------------------------------------------------------------

/** The node for one object to add. Throws, with the reason, if the object makes no sense. */
/** One object of an `add_objects` call, as the model wrote it. */
export const AddObject = AddSpec;
export type InsertCommand = Extract<Command, { type: "insert_nodes" }>;

/** What tells one object of a call from another: the text it was built from. */
export const previewKey = (spec: AddSpec): string => JSON.stringify(spec);

/** The command that adds one object of an `add_objects` call to `scene`. Throws if the object is wrong. */
export function addCommand(editor: Editor, scene: Scene, spec: AddSpec, spot: Vec3): InsertCommand {
  return { type: "insert_nodes", nodes: [newNode(editor, scene, spec, spot)], parent: spec.parent ?? null };
}

function newNode(editor: Editor, scene: Scene, spec: AddSpec, spot: Vec3): SceneNode {
  const { kind } = spec;
  checkLook(kind, spec);
  if (spec.asset !== undefined && kind !== "model") throw new Error(`\`asset\` is only for kind "model", and this is a ${kind}.`);

  const id = spec.id ?? newId((candidate) => findNode(scene, candidate) !== undefined);
  const scale = spec.scale ? toVec3(spec.scale) : ([1, 1, 1] as const);
  const rotation = spec.rotation ? toVec3(spec.rotation) : undefined;
  // Without a position, a top-level object stands on the ground where the user is looking.
  const at = (height: number): Vec3 => (spec.position ? toVec3(spec.position) : spec.parent !== undefined ? [0, 0, 0] : [spot[0], round(height, 4), spot[2]]);
  const node = (name: string, height: number, defaultRotation: Vec3 = [0, 0, 0]) => ({
    id,
    name: spec.name ?? uniqueName(scene, name),
    transform: { position: at(height), rotation: rotation ?? defaultRotation, scale },
  });

  checkPlay(kind, spec);
  const behaviour = { ...behaviourOf(undefined, spec), ...(spec.scripts?.length && { scripts: scriptsOf(spec.scripts) }) };
  if (isShape(kind)) {
    return makeNode({ ...node(WORDS.shapes[kind], primitiveBase(kind) * Math.abs(scale[1])), mesh: { type: "primitive", shape: kind }, material: material(newMaterial(kind), spec), ...behaviour });
  }
  if (kind === "camera") return makeNode({ ...node(WORDS.camera, 3), camera: { fov: spec.fov ?? DEFAULT_CAMERA.fov }, ...behaviour });
  if (kind === "sun") {
    const light = { type: "directional", color: (spec.color ?? LIGHT_COLORS.directional).toLowerCase(), intensity: spec.intensity ?? 2, castShadow: spec.shadows ?? true } as const;
    return makeNode({ ...node(WORDS.lights.directional, 5, [-50, 30, 0]), light, ...behaviour });
  }
  if (kind === "light") {
    const light = { type: "point", color: (spec.color ?? LIGHT_COLORS.point).toLowerCase(), intensity: spec.intensity ?? 12, castShadow: spec.shadows ?? false } as const;
    return makeNode({ ...node(WORDS.lights.point, 2), light, ...behaviour });
  }
  if (kind === "group") return makeNode({ ...node(WORDS.group, 0), ...behaviour });

  const asset = spec.asset === undefined ? undefined : findAsset(scene, spec.asset);
  if (!asset) {
    const known = Object.keys(scene.assets);
    throw new Error(`A model needs \`asset\`: the asset id of a model in the project. ${known.length > 0 ? `The models are: ${known.join(", ")}.` : "There are none yet. Build one with create_model, or the user can import a .glb file by dropping it on the editor."}`);
  }
  // Many models have their origin at their centre. Lift those so they stand on the ground.
  const lowest = editor.library.bounds(asset.id)?.min.y ?? 0;
  const name = asset.type === "model" ? asset.name.replace(/\.[^.]+$/, "") : asset.name;
  return makeNode({ ...node(name.slice(0, 90) || WORDS.model, lowest < 0 ? -lowest * Math.abs(scale[1]) : 0), mesh: { type: "model", asset: asset.id }, ...behaviour });
}

/** The commands for one entry of `update_objects`, against the scene as the earlier entries left it. */
function changeCommands(scene: Scene, change: ChangeSpec): Command[] {
  const node = need(scene, change.id);
  const kind = kindOf(node);
  checkLook(kind, change);
  const commands: Command[] = [];

  if (change.parent !== undefined && change.parent !== node.parent) {
    commands.push({ type: "move_node", id: node.id, parent: change.parent });
    commands.push({ type: "update_node", id: node.id, patch: { transform: reparentTransform(scene, node.id, change.parent) } });
  }

  const patch: Writable<NodePatch> = {};
  if (change.name !== undefined) patch.name = change.name;
  if (change.visible !== undefined) patch.visible = change.visible;
  if (change.position || change.rotation || change.scale) {
    patch.transform = {
      ...(change.position && { position: toVec3(change.position) }),
      ...(change.rotation && { rotation: toVec3(change.rotation) }),
      ...(change.scale && { scale: toVec3(change.scale) }),
    };
  }
  if (change.shape !== undefined) {
    if (!isShape(kind)) throw new Error(`\`shape\` turns one shape into another, and this is a ${kind}.`);
    patch.mesh = { type: "primitive", shape: change.shape };
  }
  if (isShape(kind) && (change.color !== undefined || change.finish !== undefined || change.roughness !== undefined || change.metalness !== undefined)) {
    patch.material = material(node.material ?? DEFAULT_MATERIAL, change);
  }
  if (node.light && (change.color !== undefined || change.intensity !== undefined || change.shadows !== undefined)) {
    patch.light = {
      ...node.light,
      ...(change.color !== undefined && { color: change.color.toLowerCase() }),
      ...(change.intensity !== undefined && { intensity: change.intensity }),
      ...(change.shadows !== undefined && { castShadow: change.shadows }),
    };
  }
  checkPlay(kind, change);
  if (change.physics === "none") patch.body = null;
  else if (change.physics !== undefined || (node.body && (change.friction !== undefined || change.bounce !== undefined || change.sensor !== undefined || change.lock_rotation !== undefined))) {
    patch.body = behaviourOf(node.body, change).body!;
  } else if (change.friction !== undefined || change.bounce !== undefined || change.sensor !== undefined || change.lock_rotation !== undefined) {
    throw new Error("friction, bounce, sensor and lock_rotation are for an object with a body. Give it one with `physics`.");
  }
  if (change.scripts !== undefined) patch.scripts = scriptsOf(change.scripts);
  if (change.fov !== undefined) patch.camera = { fov: change.fov };
  if (Object.keys(patch).length > 0) commands.push({ type: "update_node", id: node.id, patch });
  if (commands.length === 0) throw new Error("Nothing to change: give at least one field besides `id`.");
  return commands;
}

function material(base: Material, look: Look): Material {
  const named = look.finish === undefined ? undefined : FINISHES[look.finish as keyof typeof FINISHES];
  return {
    color: (look.color ?? base.color).toLowerCase(),
    roughness: look.roughness ?? named?.roughness ?? base.roughness,
    metalness: look.metalness ?? named?.metalness ?? base.metalness,
  };
}

/** The body an object should have, from what it has and what was asked. Nothing if it has none and none was asked for. */
function behaviourOf(now: Body | undefined, play: Play): { body?: Body } {
  if (play.physics === "none" || (play.physics === undefined && !now)) return {};
  const base = now ?? DEFAULT_BODY;
  return {
    body: {
      type: play.physics ?? base.type,
      friction: play.friction ?? base.friction,
      bounce: play.bounce ?? base.bounce,
      sensor: play.sensor ?? base.sensor,
      lockRotation: play.lock_rotation ?? base.lockRotation,
    },
  };
}

function scriptsOf(scripts: NonNullable<Play["scripts"]>): { asset: string; props: Record<string, number | string | boolean> }[] {
  return scripts.map((use) => ({ asset: use.asset, props: use.props ?? {} }));
}

/** Refuses fields about the game that mean nothing for this kind of object. */
function checkPlay(kind: string, play: Play): void {
  if (play.fov !== undefined && kind !== "camera") throw new Error(`fov is for a camera, and this is a ${kind}.`);
  if (play.physics !== undefined && play.physics !== "none" && (isLight(kind) || kind === "camera")) throw new Error(`A ${kind} draws nothing, so it cannot have a body. Put it inside a group that has one.`);
}

/** Refuses look fields that mean nothing for this kind of object, saying what would work instead. */
function checkLook(kind: string, look: Look): void {
  const surface = look.finish !== undefined || look.roughness !== undefined || look.metalness !== undefined;
  const lighting = look.intensity !== undefined || look.shadows !== undefined;
  if (surface && !isShape(kind)) throw new Error(`finish, roughness and metalness are for shapes, and this is a ${kind}.`);
  if (lighting && !isLight(kind)) throw new Error(`intensity and shadows are for a sun or a light, and this is a ${kind}.`);
  if (look.color !== undefined && !isShape(kind) && !isLight(kind)) {
    throw new Error(kind === "group" ? "A group has no color of its own. Set the color of the shapes inside it." : "A model keeps its own colors. For a model you built, change them in its program with update_model.");
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function need(scene: Scene, id: string): SceneNode {
  const node = findNode(scene, id);
  if (!node) throw new Error(`There is no object with the id "${id}". Use the ids from the editor state or from get_scene.`);
  return node;
}

/** Runs the work for one entry of a list, and says which entry it was if it fails. */
function each(where: string, work: () => void): void {
  try {
    work();
  } catch (error) {
    throw new Error(`${where}: ${error instanceof Error ? error.message : String(error)} Nothing was changed. Fix this and send the whole call again.`, { cause: error });
  }
}

/** What `look` frames when it is not told: everything that is drawn, except flat ground, which would make the rest tiny. */
function subjects(scene: Scene): string[] {
  const drawn = allNodes(scene).filter((node) => node.visible && node.mesh && !(node.mesh.type === "primitive" && node.mesh.shape === "plane"));
  return topLevelOnly(scene, drawn.map((node) => node.id));
}

function describeLine(scene: Scene, id: string): string {
  return describeNodes(scene, id).split("\n")[0]!.replace(/^- /, "");
}

/** "Tree" for one object, "3 objects" for several: what the undo button says was done. */
function counted(scene: Scene, ids: readonly string[]): string {
  return ids.length === 1 ? (findNode(scene, ids[0]!)?.name ?? "object") : `${ids.length} objects`;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
