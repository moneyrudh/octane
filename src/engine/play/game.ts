// A running game: the objects, the physics and the scripts, moved on in fixed steps.
//
// This is the whole of what runs in the sandbox. It knows nothing of the editor or of
// Three.js: it is given the objects as plain data (see setup.ts), and gives back where each
// one is after every frame. Scripts are code the editor did not write, and this is the only
// thing they can reach: the objects in `Thing`, `GameApi` and `InputApi` below.

import type RAPIER from "@dimforge/rapier3d-compat";
import { add, distance, eulerFromQuat, lookAlong, multiply, quatFromEuler, rotate, scaled, subtract, type Quat, type V3 } from "./math";
import type { ColliderSetup, EntitySetup, Frame, GameEvent, GameSetup, GameState, Hud, Keys, KeyStroke, RunReport, ScriptProblem } from "./setup";

type Rapier = typeof RAPIER;

/** Turns the text of a script into a function of the given parameter names. The sandbox uses `new Function`. */
export type Compile = (code: string, names: readonly string[]) => (...args: unknown[]) => unknown;

/** The length of one step of the game, in seconds. Physics and scripts always move by exactly this. */
export const STEP = 1 / 60;
/** The most steps taken for one frame, so that a slow frame does not snowball into a slower one. */
const MAX_STEPS_PER_FRAME = 4;
/** The most objects a game may hold, so that a script that clones without end stops with a message. */
export const MAX_OBJECTS = 2000;
const MAX_LOGS = 100;
const MAX_PROBLEMS = 20;
/** The longest a run without a screen may be, in seconds. */
export const MAX_RUN_SECONDS = 60;

const HOOKS = ["start", "update", "collide", "message"] as const;
type Hook = (typeof HOOKS)[number];

interface Instance {
  /** The script's name, for error messages. */
  readonly name: string;
  readonly hooks: Partial<Record<Hook, (...args: unknown[]) => unknown>>;
  /** Hooks that threw. Each is reported once and not called again. */
  readonly broken: Set<Hook>;
}

interface Entity {
  readonly id: string;
  readonly name: string;
  readonly setup: EntitySetup;
  parent: Entity | null;
  readonly children: Entity[];
  /** Relative to the parent. For an object with a body these are copied from the body after every step. */
  position: V3;
  rotation: Quat;
  /**
   * The angles a script last set, and the rotation they made. While the rotation is still
   * that one, a script reads back the angles it wrote, so that `self.rotation.y += 2` keeps
   * turning past 90 degrees, where angles worked out from a rotation would double back.
   */
  angles?: { readonly euler: V3; readonly of: Quat };
  scale: V3;
  /** For an object without a body: how fast it moves and turns, which the game applies itself. */
  velocity: V3;
  spin: V3;
  visible: boolean;
  alive: boolean;
  body?: RAPIER.RigidBody;
  /** The body's reach below and to the sides of its origin, for telling whether it stands on something. */
  feet: { readonly down: number; readonly x: number; readonly z: number };
  instances: Instance[];
  /** Whether its scripts have been started. Those of a hidden object wait until it is shown. */
  started: boolean;
  thing: Thing;
  /** Where it was when the game began, to tell afterwards what moved. */
  origin: V3;
}

/** Three numbers a script can read and change in place: `self.position.x += 1`. */
class Vec {
  readonly #read: () => V3;
  readonly #write: (value: V3) => void;
  constructor(read: () => V3, write: (value: V3) => void) {
    this.#read = read;
    this.#write = write;
  }
  get x(): number {
    return this.#read()[0];
  }
  set x(value: number) {
    const [, y, z] = this.#read();
    this.#write(checked([value, y, z]));
  }
  get y(): number {
    return this.#read()[1];
  }
  set y(value: number) {
    const [x, , z] = this.#read();
    this.#write(checked([x, value, z]));
  }
  get z(): number {
    return this.#read()[2];
  }
  set z(value: number) {
    const [x, y] = this.#read();
    this.#write(checked([x, y, value]));
  }
  set(x: unknown, y?: unknown, z?: unknown): void {
    this.#write(toV3(y === undefined && z === undefined ? x : [x, y, z]));
  }
  toArray(): V3 {
    return this.#read();
  }
  toString(): string {
    return `[${this.#read().map((value) => Math.round(value * 1000) / 1000).join(", ")}]`;
  }
}

/**
 * An object of the game, as a script sees it. `self` is one, and so is whatever `game.find`
 * returns. Everything a script can do to an object is a member of this class.
 */
class Thing {
  readonly #game: Game;
  readonly #entity: Entity;
  declare readonly name: string;
  declare readonly id: string;
  /** Relative to the parent; for an object at the top level, its place in the scene. */
  declare readonly position: Vec;
  /** Degrees about X, Y and Z. */
  declare readonly rotation: Vec;
  declare readonly scale: Vec;
  /** Units a second. */
  declare readonly velocity: Vec;
  /** Degrees a second about each axis. */
  declare readonly spin: Vec;

  constructor(game: Game, entity: Entity) {
    this.#game = game;
    this.#entity = entity;
    const fixed = { enumerable: true, writable: false };
    // Assigning to one of these (`self.position = [0, 1, 0]`) is turned into a change of its numbers.
    const vector = (key: string, read: () => V3, write: (value: V3) => void) => {
      const vec = new Vec(read, write);
      Object.defineProperty(this, key, { enumerable: true, get: () => vec, set: (value: unknown) => write(toV3(value)) });
    };
    Object.defineProperty(this, "name", { ...fixed, value: entity.name });
    Object.defineProperty(this, "id", { ...fixed, value: entity.id });
    vector("position", () => [...entity.position], (value) => game.place(entity, value, undefined));
    vector(
      "rotation",
      () => (entity.angles?.of === entity.rotation ? [...entity.angles.euler] : eulerFromQuat(entity.rotation)),
      (value) => {
        game.place(entity, undefined, quatFromEuler(value));
        entity.angles = { euler: value, of: entity.rotation };
      },
    );
    vector("scale", () => [...entity.scale], (value) => void (entity.scale = value));
    vector("velocity", () => game.velocityOf(entity), (value) => game.setVelocity(entity, value));
    vector("spin", () => game.spinOf(entity), (value) => game.setSpin(entity, value));
  }

  get visible(): boolean {
    return this.#entity.visible;
  }
  set visible(value: boolean) {
    this.#game.show(this.#entity, Boolean(value));
  }
  /** Set only: the color of a shape, as "#rrggbb". */
  set color(value: string) {
    if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) throw new Error(`color must be like "#ff8800", and it was set to ${JSON.stringify(value)}`);
    this.#game.emit({ type: "look", id: this.#entity.id, color: value.toLowerCase() });
  }
  /** Whether it is still in the game. False once it has been destroyed. */
  get alive(): boolean {
    return this.#entity.alive;
  }
  /** True while a body stands on something. */
  get grounded(): boolean {
    return this.#game.grounded(this.#entity);
  }
  get parent(): Thing | null {
    return this.#entity.parent?.thing ?? null;
  }
  get children(): Thing[] {
    return this.#entity.children.filter((child) => child.alive).map((child) => child.thing);
  }
  /** An object inside this one, by name. */
  find(name: string): Thing | null {
    return this.#game.search(name, this.#entity.children)[0]?.thing ?? null;
  }
  /** A shove. For a dynamic body it is an impulse; anything else simply gains the speed. */
  push(x: unknown, y?: unknown, z?: unknown): void {
    this.#game.push(this.#entity, toV3(y === undefined && z === undefined ? x : [x, y, z]));
  }
  /** Turns it so that its front (-Z) faces a point or another object. */
  lookAt(x: unknown, y?: unknown, z?: unknown): void {
    const target = x instanceof Thing ? this.#game.worldPosition(x.#entity) : toV3(y === undefined && z === undefined ? x : [x, y, z]);
    this.#game.place(this.#entity, undefined, lookAlong(subtract(target, this.#game.worldPosition(this.#entity))));
  }
  distanceTo(x: unknown, y?: unknown, z?: unknown): number {
    const target = x instanceof Thing ? this.#game.worldPosition(x.#entity) : toV3(y === undefined && z === undefined ? x : [x, y, z]);
    return distance(target, this.#game.worldPosition(this.#entity));
  }
  /** A copy of this object and everything inside it, scripts included. */
  clone(options: { position?: unknown; rotation?: unknown; velocity?: unknown } = {}): Thing {
    const copy = this.#game.clone(this.#entity);
    if (options.position !== undefined) copy.thing.position.set(options.position);
    if (options.rotation !== undefined) copy.thing.rotation.set(options.rotation);
    if (options.velocity !== undefined) copy.thing.velocity.set(options.velocity);
    return copy.thing;
  }
  /** Takes it out of the game, with everything inside it. */
  destroy(): void {
    this.#game.destroy(this.#entity);
  }
  /** Calls `message(name, data)` in this object's scripts. */
  send(name: string, data?: unknown): void {
    this.#game.call(this.#entity, "message", String(name), data);
  }
  toString(): string {
    return `${this.name} at ${this.position.toString()}`;
  }
}

export class Game {
  private readonly rapier: Rapier;
  private readonly compile: Compile;
  private readonly scripts: GameSetup["scripts"];
  private readonly world: RAPIER.World;
  private readonly queue: RAPIER.EventQueue;
  private readonly entities = new Map<string, Entity>();
  /** Which object each collider belongs to, by the collider's handle. */
  private readonly owners = new Map<number, Entity>();
  private readonly doomed = new Set<Entity>();
  private readonly touches: [Entity, Entity][] = [];

  private state: GameState = "running";
  private restart = false;
  private time = 0;
  private spare = 0;
  private copies = 0;

  private held = new Set<string>();
  private pressed = new Set<string>();
  private released = new Set<string>();

  private readonly hudLines = new Map<string, string>();
  private banner: { text: string; until: number } | null = null;
  private hudSent = "";
  private listChanged = true;
  private events: GameEvent[] = [];
  private problems: ScriptProblem[] = [];
  private logs: string[] = [];
  private problemCount = 0;
  private logCount = 0;

  private readonly gameApi: Readonly<Record<string, unknown>>;
  private readonly inputApi: Readonly<Record<string, unknown>>;

  constructor(rapier: Rapier, setup: GameSetup, compile: Compile) {
    this.rapier = rapier;
    this.compile = compile;
    this.scripts = setup.scripts;
    this.world = new rapier.World({ x: 0, y: -setup.gravity, z: 0 });
    this.world.timestep = STEP;
    this.queue = new rapier.EventQueue(true);
    this.gameApi = this.makeGameApi();
    this.inputApi = this.makeInputApi();

    for (const entity of setup.entities) this.addEntity(entity, entity.parent === null ? null : (this.entities.get(entity.parent) ?? null));
    // Ray casts read what the last step left behind, so one vanishingly short step is taken
    // before any script runs. What already touches is kept for the first real step to report.
    this.world.timestep = 1e-4;
    this.world.step(this.queue);
    this.world.timestep = STEP;
    this.collectTouches();
    // Every object exists before any script runs, so a script can find the others as it starts.
    for (const entity of [...this.entities.values()]) this.startScripts(entity);
  }

  /** Moves the game on by the time a frame took, in whole steps, and returns what to show. */
  advance(dt: number, keys: Keys): Frame {
    this.spare = Math.min(this.spare + Math.max(0, dt), STEP * MAX_STEPS_PER_FRAME);
    // The small allowance is for the rounding that adding up frame times leaves behind.
    while (this.spare >= STEP - 1e-9) {
      this.step(keys);
      this.spare = Math.max(0, this.spare - STEP);
    }
    return this.frame();
  }

  /** Plays the game without a screen, as fast as it will go. */
  run(seconds: number, strokes: readonly KeyStroke[]): RunReport {
    const steps = Math.round(Math.min(Math.max(seconds, 0), MAX_RUN_SECONDS) / STEP);
    const spawned: string[] = [];
    const destroyed: string[] = [];
    let taken = 0;
    for (; taken < steps && this.state === "running" && !this.restart; taken++) {
      const at = taken * STEP;
      // A tap is held for two steps, so that a script that looks every step is sure to see it.
      this.step(strokes.filter((stroke) => stroke.at <= at + 1e-9 && at < stroke.at + Math.max(stroke.hold ?? 0, STEP * 2) - 1e-9).map((stroke) => stroke.key));
    }
    for (const event of this.events) {
      if (event.type === "spawn") spawned.push(this.names.get(event.ids[0]![1]) ?? "?");
      if (event.type === "destroy") destroyed.push(this.names.get(event.id) ?? "?");
    }
    const objects = [...this.entities.values()].map((entity) => {
      const position = this.worldPosition(entity).map((value) => Math.round(value * 100) / 100) as V3;
      return { id: entity.id, name: entity.name, from: entity.origin, position, moved: distance(position, entity.origin) > 0.02 };
    });
    const problems = [...this.problems];
    const logs = [...this.logs];
    return { seconds: Math.round(taken * STEP * 100) / 100, state: this.state, hud: this.hud(), problems, logs, objects, spawned, destroyed, frame: this.frame() };
  }

  dispose(): void {
    this.queue.free();
    this.world.free();
  }

  // -------------------------------------------------------------------------
  // One step
  // -------------------------------------------------------------------------

  private step(keys: Keys): void {
    if (this.state !== "running") return;
    const now = new Set(keys);
    this.pressed = new Set([...now].filter((key) => !this.held.has(key)));
    this.released = new Set([...this.held].filter((key) => !now.has(key)));
    this.held = now;
    this.time += STEP;

    for (const entity of [...this.entities.values()]) {
      if (this.active(entity)) this.call(entity, "update", STEP);
    }
    this.sweep();

    // Objects without a body are moved by the game itself.
    for (const entity of this.entities.values()) {
      if (entity.body || !this.active(entity)) continue;
      if (entity.velocity.some((part) => part !== 0)) entity.position = add(entity.position, entity.velocity.map((part) => part * STEP) as V3);
      if (entity.spin.some((part) => part !== 0)) entity.rotation = multiply(quatFromEuler(entity.spin.map((part) => part * STEP) as V3), entity.rotation);
    }

    this.world.step(this.queue);
    for (const entity of this.entities.values()) {
      if (!entity.body) continue;
      const at = entity.body.translation();
      const turned = entity.body.rotation();
      entity.position = [at.x, at.y, at.z];
      // Kept as the same list while nothing turned it, which is how the angles a script set stay readable.
      const [x, y, z, w] = entity.rotation;
      if (Math.abs(turned.x - x) + Math.abs(turned.y - y) + Math.abs(turned.z - z) + Math.abs(turned.w - w) > 1e-7) entity.rotation = [turned.x, turned.y, turned.z, turned.w];
    }

    this.collectTouches();
    for (const [a, b] of this.touches.splice(0)) {
      if (this.active(a) && this.active(b)) this.call(a, "collide", b.thing);
      if (this.active(a) && this.active(b)) this.call(b, "collide", a.thing);
    }
    this.sweep();
    if (this.banner && this.banner.until <= this.time) this.banner = null;
  }

  /** Notes which objects have just begun to touch. */
  private collectTouches(): void {
    this.queue.drainCollisionEvents((first, second, started) => {
      const a = this.owners.get(first);
      const b = this.owners.get(second);
      if (started && a && b && a !== b) this.touches.push([a, b]);
    });
  }

  /** Removes what was destroyed during the step. It waits until now so that nothing vanishes halfway through a script. */
  private sweep(): void {
    for (const entity of this.doomed) {
      if (entity.body) {
        for (let i = 0; i < entity.body.numColliders(); i++) this.owners.delete(entity.body.collider(i).handle);
        this.world.removeRigidBody(entity.body);
      }
      this.entities.delete(entity.id);
      if (entity.parent) entity.parent.children.splice(entity.parent.children.indexOf(entity), 1);
    }
    if (this.doomed.size > 0) this.listChanged = true;
    this.doomed.clear();
  }

  private frame(): Frame {
    const alive = [...this.entities.values()];
    const transforms = new Float32Array(alive.length * 10);
    alive.forEach((entity, index) => {
      transforms.set(entity.position, index * 10);
      transforms.set(entity.rotation, index * 10 + 3);
      transforms.set(entity.scale, index * 10 + 7);
    });
    const hud = this.hud();
    const hudText = JSON.stringify(hud);
    const frame: Frame = {
      ...(this.listChanged && { ids: alive.map((entity) => entity.id) }),
      transforms,
      events: this.events,
      ...(hudText !== this.hudSent && { hud }),
      state: this.state,
      restart: this.restart,
      problems: this.problems,
      logs: this.logs,
    };
    this.listChanged = false;
    this.hudSent = hudText;
    this.events = [];
    this.problems = [];
    this.logs = [];
    return frame;
  }

  private hud(): Hud {
    return { lines: [...this.hudLines.entries()], message: this.banner?.text ?? null };
  }

  // -------------------------------------------------------------------------
  // Objects
  // -------------------------------------------------------------------------

  /** The names of every object there has been, so that one that is gone can still be named. */
  private readonly names = new Map<string, string>();

  private addEntity(setup: EntitySetup, parent: Entity | null): Entity {
    if (this.entities.size >= MAX_OBJECTS) throw new Error(`The game has ${MAX_OBJECTS} objects, which is the most it can hold. Destroy the ones that are no longer needed.`);
    const entity: Entity = {
      id: setup.id,
      name: setup.name,
      setup,
      parent,
      children: [],
      position: [...setup.position],
      rotation: [...setup.rotation],
      scale: [...setup.scale],
      velocity: [0, 0, 0],
      spin: [0, 0, 0],
      visible: setup.visible,
      alive: true,
      feet: { down: 0, x: 0, z: 0 },
      instances: [],
      started: false,
      thing: undefined as unknown as Thing,
      origin: [0, 0, 0],
    };
    entity.thing = new Thing(this, entity);
    parent?.children.push(entity);
    this.entities.set(entity.id, entity);
    this.names.set(entity.id, entity.name);
    this.listChanged = true;
    if (setup.body) this.addBody(entity, setup.body);
    entity.origin = this.worldPosition(entity).map((value) => Math.round(value * 100) / 100) as V3;
    return entity;
  }

  private addBody(entity: Entity, setup: NonNullable<EntitySetup["body"]>): void {
    const { RigidBodyDesc, ActiveEvents, ActiveCollisionTypes } = this.rapier;
    const desc = setup.type === "static" ? RigidBodyDesc.fixed() : setup.type === "dynamic" ? RigidBodyDesc.dynamic() : RigidBodyDesc.kinematicVelocityBased();
    desc.setTranslation(...entity.position).setRotation(quatObject(entity.rotation));
    // Small fast things would otherwise pass through thin walls between two steps.
    if (setup.type === "dynamic") desc.setCcdEnabled(true);
    if (setup.lockRotation) desc.lockRotations();
    const body = this.world.createRigidBody(desc);

    const low: V3 = [Infinity, Infinity, Infinity];
    const high: V3 = [-Infinity, -Infinity, -Infinity];
    const reach = (point: Readonly<V3>) => point.forEach((value, axis) => ((low[axis] = Math.min(low[axis]!, value)), (high[axis] = Math.max(high[axis]!, value))));
    for (const part of setup.colliders) {
      const collider = this.colliderDesc(part, setup.type, reach);
      if (!collider) continue;
      collider.setFriction(setup.friction).setRestitution(setup.bounce).setSensor(setup.sensor).setActiveEvents(ActiveEvents.COLLISION_EVENTS);
      // By default a body that is moved by its script reports nothing when it meets one that never moves. Games want to know.
      collider.setActiveCollisionTypes(ActiveCollisionTypes.DEFAULT | ActiveCollisionTypes.KINEMATIC_FIXED | ActiveCollisionTypes.KINEMATIC_KINEMATIC);
      this.owners.set(this.world.createCollider(collider, body).handle, entity);
    }
    entity.body = body;
    if (low[1] !== Infinity) entity.feet = { down: -low[1], x: (high[0] - low[0]) / 2, z: (high[2] - low[2]) / 2 };
    if (!this.active(entity)) body.setEnabled(false);
  }

  private colliderDesc(part: ColliderSetup, type: string, reach: (point: Readonly<V3>) => void): RAPIER.ColliderDesc | null {
    const { ColliderDesc } = this.rapier;
    if (part.shape === "box") {
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) reach(add(part.position, rotate([sx * part.half[0], sy * part.half[1], sz * part.half[2]], part.rotation)));
      // A box with no thickness, such as a floor made from a plane, is given a little so that nothing falls through it.
      const half = part.half.map((value) => Math.max(value, 0.005)) as V3;
      return ColliderDesc.cuboid(...half).setTranslation(...part.position).setRotation(quatObject(part.rotation));
    }
    if (part.shape === "ball") {
      reach(subtract(part.position, [part.radius, part.radius, part.radius]));
      reach(add(part.position, [part.radius, part.radius, part.radius]));
      return ColliderDesc.ball(part.radius).setTranslation(...part.position);
    }
    const points = part.shape === "hull" ? part.points : part.positions;
    for (let i = 0; i + 2 < points.length; i += 3) reach([points[i]!, points[i + 1]!, points[i + 2]!]);
    if (part.shape === "hull") return ColliderDesc.convexHull(part.points);
    // The exact surface only works for a body that never moves; one that moves gets the hull of the same points.
    if (type !== "static") return ColliderDesc.convexHull(part.positions);
    return ColliderDesc.trimesh(part.positions, Uint32Array.from({ length: part.positions.length / 3 }, (_, index) => index));
  }

  /** Whether an object takes part: it and everything above it is shown and still in the game. */
  private active(entity: Entity): boolean {
    for (let current: Entity | null = entity; current; current = current.parent) {
      if (!current.visible || !current.alive) return false;
    }
    return true;
  }

  worldPosition(entity: Entity): V3 {
    let position: V3 = [...entity.position];
    for (let above = entity.parent; above; above = above.parent) position = add(above.position, rotate(scaled(position, above.scale), above.rotation));
    return position;
  }

  /** Moves or turns an object at once. A body is put there without passing through what lies between. */
  place(entity: Entity, position: V3 | undefined, rotation: Quat | undefined): void {
    if (position) entity.position = position;
    if (rotation) entity.rotation = rotation;
    if (!entity.body) return;
    if (position) entity.body.setTranslation({ x: position[0], y: position[1], z: position[2] }, true);
    if (rotation) entity.body.setRotation(quatObject(rotation), true);
  }

  velocityOf(entity: Entity): V3 {
    if (!entity.body) return [...entity.velocity];
    const { x, y, z } = entity.body.linvel();
    return [x, y, z];
  }

  setVelocity(entity: Entity, value: V3): void {
    if (!entity.body) entity.velocity = value;
    else if (entity.body.isFixed()) throw new Error(`"${entity.name}" has a static body, which never moves. Give it a dynamic or kinematic body to move it.`);
    else entity.body.setLinvel({ x: value[0], y: value[1], z: value[2] }, true);
  }

  /** How fast it turns, in degrees a second about each axis. */
  spinOf(entity: Entity): V3 {
    if (!entity.body) return [...entity.spin];
    const { x, y, z } = entity.body.angvel();
    return [x, y, z].map((part) => (part * 180) / Math.PI) as V3;
  }

  setSpin(entity: Entity, value: V3): void {
    if (!entity.body) entity.spin = value;
    else if (!entity.body.isFixed()) entity.body.setAngvel({ x: (value[0] * Math.PI) / 180, y: (value[1] * Math.PI) / 180, z: (value[2] * Math.PI) / 180 }, true);
  }

  push(entity: Entity, value: V3): void {
    if (entity.body?.isDynamic()) entity.body.applyImpulse({ x: value[0], y: value[1], z: value[2] }, true);
    else this.setVelocity(entity, add(this.velocityOf(entity), value));
  }

  show(entity: Entity, visible: boolean): void {
    if (entity.visible === visible) return;
    entity.visible = visible;
    this.emit({ type: "look", id: entity.id, visible });
    // What is hidden takes no part, and neither does anything inside it.
    const visit = (current: Entity) => {
      current.body?.setEnabled(this.active(current));
      this.startScripts(current);
      current.children.forEach(visit);
    };
    visit(entity);
  }

  grounded(entity: Entity): boolean {
    const { body, feet } = entity;
    if (!body) return false;
    const { x, y, z } = body.translation();
    const { Ray, QueryFilterFlags } = this.rapier;
    // One ray under the middle and four under the edges, so that standing half on a ledge still counts.
    const spots: [number, number][] = [[0, 0], [feet.x * 0.7, 0], [-feet.x * 0.7, 0], [0, feet.z * 0.7], [0, -feet.z * 0.7]];
    return spots.some(([dx, dz]) => this.world.castRay(new Ray({ x: x + dx, y: y - feet.down + 0.05, z: z + dz }, { x: 0, y: -1, z: 0 }), 0.15, true, QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, body) !== null);
  }

  destroy(entity: Entity): void {
    if (!entity.alive) return;
    const visit = (current: Entity) => {
      current.alive = false;
      current.body?.setEnabled(false);
      this.doomed.add(current);
      current.children.forEach(visit);
    };
    visit(entity);
    this.emit({ type: "destroy", id: entity.id });
  }

  clone(source: Entity): Entity {
    if (!source.alive) throw new Error(`"${source.name}" has been destroyed, so it cannot be cloned.`);
    const ids: [string, string][] = [];
    const copy = (original: Entity, parent: Entity | null): Entity => {
      let id: string;
      do id = `c${++this.copies}`;
      while (this.names.has(id));
      ids.push([original.id, id]);
      // The copy starts where the original is now, not where it was when the game began.
      const made = this.addEntity({ ...original.setup, id, position: [...original.position], rotation: [...original.rotation], scale: [...original.scale], visible: original === source ? true : original.visible }, parent);
      for (const child of original.children) if (child.alive) copy(child, made);
      return made;
    };
    const made = copy(source, source.parent);
    this.emit({ type: "spawn", ids });
    // A hidden object is the usual thing to copy from, and a copy is wanted for showing.
    if (!source.visible) this.emit({ type: "look", id: made.id, visible: true });
    const start = (entity: Entity) => {
      this.startScripts(entity);
      entity.children.forEach(start);
    };
    start(made);
    return made;
  }

  /** Objects among `among` with this name. "Coin" also finds "Coin 2" and "Coin 3", the names copies are given in the editor. */
  search(name: string, among: Iterable<Entity>): Entity[] {
    const wanted = String(name);
    return [...among].filter((entity) => entity.alive && (entity.name === wanted || (entity.name.startsWith(`${wanted} `) && /^\d+$/.test(entity.name.slice(wanted.length + 1)))));
  }

  emit(event: GameEvent): void {
    this.events.push(event);
  }

  // -------------------------------------------------------------------------
  // Scripts
  // -------------------------------------------------------------------------

  private startScripts(entity: Entity): void {
    if (entity.started || !this.active(entity)) return;
    entity.started = true;
    entity.instances = entity.setup.scripts.map(({ asset, props }) => {
      const script = this.scripts[asset];
      const instance: Instance = { name: script?.name ?? asset, hooks: {}, broken: new Set() };
      if (!script) return instance;
      try {
        // The script's own top level runs now. Whichever of the hooks it defined are picked up at its end.
        const made = this.compile(`${script.code}\n;return { ${HOOKS.map((hook) => `${hook}: typeof ${hook} === "function" ? ${hook} : undefined`).join(", ")} };`, ["self", "game", "input", "props"]);
        Object.assign(instance.hooks, made(entity.thing, this.gameApi, this.inputApi, Object.freeze({ ...props })));
      } catch (error) {
        this.report(entity, instance, "start", error);
      }
      return instance;
    });
    this.call(entity, "start");
  }

  /** Calls one hook of every script on an object. A hook that throws is reported once and left alone from then on. */
  call(entity: Entity, hook: Hook, ...args: unknown[]): void {
    for (const instance of entity.instances) {
      const run = instance.hooks[hook];
      if (!run || instance.broken.has(hook)) continue;
      try {
        run(...args);
      } catch (error) {
        this.report(entity, instance, hook, error);
      }
    }
  }

  private report(entity: Entity, instance: Instance, where: Hook, error: unknown): void {
    instance.broken.add(where);
    if (++this.problemCount > MAX_PROBLEMS) return;
    // Not `instanceof Error`: under Node a script has its own set of globals, and its errors are of that set's `Error`.
    const thrown = typeof error === "object" && error !== null ? (error as { name?: unknown; message?: unknown; stack?: unknown }) : {};
    const text = typeof thrown.message === "string" ? `${typeof thrown.name !== "string" || thrown.name === "Error" ? "" : `${thrown.name}: `}${thrown.message}` : String(error);
    // The engine wraps a script in two lines of its own.
    const at = /, <anonymous>:(\d+):\d+\)/.exec(typeof thrown.stack === "string" ? thrown.stack : "");
    const line = at ? Number(at[1]) - 2 : 0;
    this.problems.push({ script: instance.name, object: entity.name, where, message: line >= 1 ? `${text} (line ${line})` : text });
  }

  private makeGameApi(): Readonly<Record<string, unknown>> {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the getter below has its own `this`
    const game = this;
    const end = (state: GameState, text: unknown, fallback: string) => {
      if (this.state !== "running") return;
      this.state = state;
      this.banner = { text: typeof text === "string" && text !== "" ? text.slice(0, 80) : fallback, until: Infinity };
    };
    return Object.freeze({
      /** Seconds since the game began. */
      get time(): number {
        return game.time;
      },
      find: (name: string): Thing | null => this.search(name, this.entities.values())[0]?.thing ?? null,
      findAll: (name: string): Thing[] => this.search(name, this.entities.values()).map((entity) => entity.thing),
      /** Shows `label: value` in the corner of the screen. With no value, takes the line away. */
      hud: (label: unknown, value?: unknown): void => {
        const key = String(label).slice(0, 40);
        if (value === undefined || value === null) this.hudLines.delete(key);
        else if (this.hudLines.size < 12 || this.hudLines.has(key)) this.hudLines.set(key, (typeof value === "number" ? String(Math.round(value * 100) / 100) : typeof value === "string" ? value : safeJson(value)).slice(0, 60));
      },
      /** Shows words large in the middle of the screen for a while. */
      message: (text: unknown, seconds: unknown = 2): void => {
        this.banner = { text: String(text).slice(0, 80), until: this.time + (typeof seconds === "number" && seconds > 0 ? seconds : 2) };
      },
      win: (text?: unknown): void => end("won", text, "You win!"),
      lose: (text?: unknown): void => end("lost", text, "Game over"),
      restart: (): void => void (this.restart = true),
      /** The first thing a straight line hits, or null. `direction` need not have length 1. */
      raycast: (from: unknown, direction: unknown, reach: unknown = 100): { thing: Thing; point: { x: number; y: number; z: number }; distance: number } | null => {
        const origin = toV3(from);
        const along = toV3(direction);
        const length = Math.hypot(...along);
        if (length < 1e-9) return null;
        const dir = along.map((part) => part / length) as V3;
        const hit = this.world.castRay(new this.rapier.Ray({ x: origin[0], y: origin[1], z: origin[2] }, { x: dir[0], y: dir[1], z: dir[2] }), typeof reach === "number" && reach > 0 ? reach : 100, true, this.rapier.QueryFilterFlags.EXCLUDE_SENSORS);
        const owner = hit ? this.owners.get(hit.collider.handle) : undefined;
        if (!hit || !owner) return null;
        const point = add(origin, dir.map((part) => part * hit.timeOfImpact) as V3);
        return { thing: owner.thing, point: { x: point[0], y: point[1], z: point[2] }, distance: hit.timeOfImpact };
      },
      /** Writes a line to the game's log, for finding out what a script is doing. */
      log: (...parts: unknown[]): void => {
        if (++this.logCount > MAX_LOGS) return;
        this.logs.push(parts.map((part) => (typeof part === "string" ? part : part instanceof Thing || part instanceof Vec ? part.toString() : safeJson(part))).join(" ").slice(0, 300));
      },
    });
  }

  private makeInputApi(): Readonly<Record<string, unknown>> {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the getters below have their own `this`
    const game = this;
    const any = (keys: readonly string[]) => keys.some((key) => game.held.has(key));
    return Object.freeze({
      /** Held down now. */
      down: (key: unknown): boolean => this.held.has(String(key).toLowerCase()),
      /** Went down on this step. */
      pressed: (key: unknown): boolean => this.pressed.has(String(key).toLowerCase()),
      /** Came up on this step. */
      released: (key: unknown): boolean => this.released.has(String(key).toLowerCase()),
      /** -1 for left (A or the left arrow), 1 for right, 0 for neither or both. */
      get x(): number {
        return (any(["d", "right"]) ? 1 : 0) - (any(["a", "left"]) ? 1 : 0);
      },
      /** 1 for forward or up (W or the up arrow), -1 for back or down. */
      get y(): number {
        return (any(["w", "up"]) ? 1 : 0) - (any(["s", "down"]) ? 1 : 0);
      },
    });
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Three numbers from whatever a script handed over: a list, an object with x, y and z, or a `Vec`. */
function toV3(value: unknown): V3 {
  if (value instanceof Vec) return value.toArray();
  if (value instanceof Thing) return value.position.toArray();
  if (Array.isArray(value) && value.length === 3) return checked(value as V3);
  if (typeof value === "object" && value !== null && "x" in value && "y" in value && "z" in value) return checked([value.x, value.y, value.z] as V3);
  throw new Error(`expected three numbers, as [x, y, z] or { x, y, z }, and got ${safeJson(value)}`);
}

function checked(value: V3): V3 {
  if (!value.every((part) => typeof part === "number" && Number.isFinite(part))) throw new Error(`expected three numbers, and got [${value.map(String).join(", ")}]`);
  return [value[0], value[1], value[2]];
}

function quatObject([x, y, z, w]: Readonly<Quat>): { x: number; y: number; z: number; w: number } {
  return { x, y, z, w };
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
