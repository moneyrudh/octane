// What passes between the editor and a running game. The game runs in the sandbox (see
// sandbox.ts), so everything here is plain data that can be posted to a worker.

import type { Quat, V3 } from "./math";

/** The solid form of part of a body, in the body's own space with the object's scale already applied. */
export type ColliderSetup =
  | { readonly shape: "box"; readonly half: V3; readonly position: V3; readonly rotation: Quat }
  | { readonly shape: "ball"; readonly radius: number; readonly position: V3 }
  /** The tightest shape with no dents around these points. Used for anything that moves. */
  | { readonly shape: "hull"; readonly points: Float32Array }
  /** The exact surface, as triangles of three corners each. Only for things that never move. */
  | { readonly shape: "mesh"; readonly positions: Float32Array };

export interface BodySetup {
  readonly type: "static" | "dynamic" | "kinematic";
  readonly friction: number;
  readonly bounce: number;
  readonly sensor: boolean;
  readonly lockRotation: boolean;
  readonly colliders: readonly ColliderSetup[];
}

export type PropValue = number | string | boolean;

/** One object of the game. An object with a body is always at the top level, placed in the scene's own space. */
export interface EntitySetup {
  readonly id: string;
  readonly name: string;
  readonly parent: string | null;
  /** Relative to the parent. */
  readonly position: V3;
  readonly rotation: Quat;
  readonly scale: V3;
  readonly visible: boolean;
  readonly body?: BodySetup;
  readonly scripts: readonly { readonly asset: string; readonly props: Readonly<Record<string, PropValue>> }[];
}

export interface GameSetup {
  /** How hard things are pulled down. */
  readonly gravity: number;
  /** Parents before their children. */
  readonly entities: readonly EntitySetup[];
  readonly scripts: Readonly<Record<string, { readonly name: string; readonly code: string }>>;
}

/** The keys held down, by the names scripts use: "a", "space", "left". */
export type Keys = readonly string[];

/** Something that happened in the game that the editor has to show. */
export type GameEvent =
  /** A copy was made. `ids` pairs every object of the original with its copy, the top one first. */
  | { readonly type: "spawn"; readonly ids: readonly (readonly [source: string, copy: string])[] }
  | { readonly type: "destroy"; readonly id: string }
  | { readonly type: "look"; readonly id: string; readonly visible?: boolean; readonly color?: string };

export interface ScriptProblem {
  /** The script's name, and the object it was running on. */
  readonly script: string;
  readonly object: string;
  /** Where it went wrong: "start", "update", "collide" or "message". */
  readonly where: string;
  readonly message: string;
}

export interface Hud {
  /** Lines shown in a corner: a label and its value. */
  readonly lines: readonly (readonly [label: string, value: string])[];
  /** Words shown large in the middle, if any. */
  readonly message: string | null;
}

export type GameState = "running" | "won" | "lost";

/** What the game hands back after each frame. */
export interface Frame {
  /** The objects in the game now, in the order of `transforms`. Only sent when the list has changed. */
  readonly ids?: readonly string[];
  /** Ten numbers per object: position, rotation (x, y, z, w) and scale, relative to its parent. */
  readonly transforms: Float32Array;
  readonly events: readonly GameEvent[];
  /** Only sent when it has changed. */
  readonly hud?: Hud;
  readonly state: GameState;
  /** A script asked for the game to start again. */
  readonly restart: boolean;
  readonly problems: readonly ScriptProblem[];
  readonly logs: readonly string[];
}

/** A key going down or up at a moment of a scripted run, in seconds from its start. */
export interface KeyStroke {
  readonly at: number;
  readonly key: string;
  /** How long it is held. Left out, it is a tap. */
  readonly hold?: number;
}

/** What a run of the game without a screen came to. */
export interface RunReport {
  readonly seconds: number;
  readonly state: GameState;
  readonly hud: Hud;
  readonly problems: readonly ScriptProblem[];
  readonly logs: readonly string[];
  /** Every object that is in the game at the end, with where it began and where it is, in the scene's space. */
  readonly objects: readonly { readonly id: string; readonly name: string; readonly from: V3; readonly position: V3; readonly moved: boolean }[];
  /** Objects that were made or removed during the run, by name. */
  readonly spawned: readonly string[];
  readonly destroyed: readonly string[];
  /** The last frame, for showing the end of the run. */
  readonly frame: Frame;
}

/** A running game, wherever it runs. */
export interface GameLink {
  /** Moves the game on by `dt` seconds with these keys held, and resolves with what to show. */
  frame(dt: number, keys: Keys): Promise<Frame>;
  /** Plays `seconds` of the game as fast as it will go, pressing the given keys at their times. */
  run(seconds: number, strokes: readonly KeyStroke[]): Promise<RunReport>;
  stop(): void;
}

/** Starts games. Rejects if the game cannot be started at all. */
export type GameHost = (setup: GameSetup) => Promise<GameLink>;

/** Says what is wrong with the syntax of a script, in a line, or resolves with undefined if it parses. It does not run the script. */
export type ScriptChecker = (code: string) => Promise<string | undefined>;

/** The names scripts use for keys. Letters and digits are themselves. */
export const KEY_NAMES: Readonly<Record<string, string>> = {
  " ": "space",
  Spacebar: "space",
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  Enter: "enter",
  Shift: "shift",
  Control: "ctrl",
  Tab: "tab",
};

/** The name scripts use for a key of the keyboard, or undefined for keys games are not given. */
export function keyName(key: string): string | undefined {
  if (key.length === 1 && /[a-z0-9]/i.test(key)) return key.toLowerCase();
  return KEY_NAMES[key];
}
