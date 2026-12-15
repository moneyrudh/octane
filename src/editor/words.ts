// The editor's vocabulary: what it calls each tool, each kind of object and each property.
// One table, so that the screen, the names of new objects, the undo history and the agent's
// replies (see agent/prompt.ts) all use the same word for the same thing. A second vocabulary, such as
// simpler words for younger children, is a second table of this shape.
//
// Plain data: no React and no DOM, so the agent can read it too.

import type { BodyType, Light, PrimitiveShape } from "../engine/scene/doc";
import type { Finish } from "./palette";
import type { Tool } from "./store";

export interface Words {
  /** The tools, as named on their buttons. */
  readonly tools: Record<Tool, string>;
  /** What an edit made with each tool is called in the undo history, as in "Move Box". */
  readonly verbs: Record<Tool, string>;
  /** The kinds of object. A new object is named after its kind. */
  readonly shapes: Record<PrimitiveShape, string>;
  readonly lights: Record<Light["type"], string>;
  /** An object with no shape of its own, which holds other objects. */
  readonly group: string;
  /** A model: one imported from a file, or one the agent built. */
  readonly model: string;
  /** What the game is seen through. */
  readonly camera: string;
  /** The titles of the parts of the screen. */
  readonly panels: { readonly scene: string; readonly assets: string; readonly add: string; readonly agent: string };
  /** The names of what can be changed in the inspector. */
  readonly properties: {
    readonly transform: string;
    readonly position: string;
    readonly rotation: string;
    readonly scale: string;
    readonly shape: string;
    readonly color: string;
    readonly finish: string;
    readonly roughness: string;
    readonly metalness: string;
    readonly light: string;
    readonly kind: string;
    readonly intensity: string;
    readonly shadows: string;
    readonly background: string;
    readonly ambient: string;
    /** How an object takes part in physics when the game is played. */
    readonly physics: string;
    readonly friction: string;
    readonly bounce: string;
    /** A body that things pass through, and that only notices them. */
    readonly sensor: string;
    /** A body that never tips over. */
    readonly upright: string;
    readonly scripts: string;
    readonly gravity: string;
    /** A camera's angle of view. */
    readonly fov: string;
  };
  /** The kinds of body, and the word for having none. */
  readonly bodies: Record<BodyType | "none", string>;
  /** A script: code that an object runs while the game is played. */
  readonly script: string;
  /** Starting and stopping the game. */
  readonly play: { readonly start: string; readonly stop: string; readonly again: string; readonly game: string };
  readonly finishes: Record<Finish, string>;
  /** Which way the handles of a tool point. */
  readonly space: { readonly world: string; readonly local: string };
  readonly snap: string;
  /** The line at the bottom of the 3D view: what to do with the tool in hand. */
  readonly hints: {
    /** Shown while nothing is selected, whichever tool is in hand. */
    readonly nothing: string;
    readonly tools: Record<Tool, string>;
  };
}

export const WORDS: Words = {
  tools: { select: "Select", move: "Move", rotate: "Rotate", scale: "Scale" },
  verbs: { select: "Edit", move: "Move", rotate: "Rotate", scale: "Scale" },
  shapes: { box: "Box", sphere: "Sphere", cylinder: "Cylinder", cone: "Cone", torus: "Torus", plane: "Plane" },
  lights: { directional: "Sun", point: "Light" },
  group: "Group",
  model: "Model",
  camera: "Camera",
  panels: { scene: "Scene", assets: "Assets", add: "Add", agent: "Agent" },
  properties: {
    transform: "Transform",
    position: "Position",
    rotation: "Rotation",
    scale: "Scale",
    shape: "Shape",
    color: "Color",
    finish: "Finish",
    roughness: "Roughness",
    metalness: "Metallic",
    light: "Light",
    kind: "Kind",
    intensity: "Intensity",
    shadows: "Shadows",
    background: "Background",
    ambient: "Ambient light",
    physics: "Physics",
    friction: "Friction",
    bounce: "Bounce",
    sensor: "Pass-through",
    upright: "Stay upright",
    scripts: "Scripts",
    gravity: "Gravity",
    fov: "View angle",
  },
  bodies: { none: "None", static: "Fixed", dynamic: "Dynamic", kinematic: "Scripted" },
  script: "Script",
  play: { start: "Play", stop: "Stop", again: "Play again", game: "Game" },
  finishes: { matte: "Matte", satin: "Satin", glossy: "Glossy", metal: "Metal" },
  space: { world: "World", local: "Local" },
  snap: "Snap",
  hints: {
    nothing: "Click an object to select it. Drag to look around.",
    tools: {
      select: "Drag to look around, right-drag to pan, scroll to zoom.",
      move: "Drag an arrow to move it one way, or a square to slide it.",
      rotate: "Drag a ring to rotate it.",
      scale: "Drag a handle to stretch it, or the middle to scale it evenly.",
    },
  },
};
