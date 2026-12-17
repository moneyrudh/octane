// How a change to the scene is shown: an object that was added grows in, one that was removed
// shrinks away, and one that changed eases to its new place, size or color, with a short glow
// around it. The look was agreed in docs/design/change-effects.html.
//
// None of this is in the document. The document changes at once; these are only the drawn
// objects catching up, so undo, saving and the agent never wait for an effect. Whoever needs
// the finished picture (the agent's screenshots, framing the camera) asks for it with `atRest`.

import { Color, Quaternion, Vector3, type Mesh, type MeshStandardMaterial, type Object3D } from "three";

/**
 * How much to make of a change.
 * - `none`: shown at once. A drag the user has in hand, a project being opened, a game.
 * - `ease`: eases to the new value with no glow. The user's own single edits: they know what they changed.
 * - `quiet`: short, with a faint glow. Undo and redo, which are pressed often and in bursts.
 * - `clear`: the full effect. The agent's edits, and anything added or removed.
 */
export type EffectStyle = "none" | "ease" | "quiet" | "clear";

interface Timing {
  /** Milliseconds to grow in, and how far past full size it swings on the way (0 for none). */
  readonly enter: number;
  readonly bounce: number;
  readonly change: number;
  /** Leaving is quicker than arriving: what is gone should not linger. */
  readonly leave: number;
  /** The glow at its brightest, 0 to 1, and how long it takes to fade. */
  readonly glow: number;
  readonly glowMs: number;
}

const TIMINGS: Record<Exclude<EffectStyle, "none">, Timing> = {
  ease: { enter: 280, bounce: 0, change: 280, leave: 190, glow: 0, glowMs: 0 },
  quiet: { enter: 180, bounce: 0, change: 160, leave: 130, glow: 0.45, glowMs: 520 },
  clear: { enter: 340, bounce: 1.5, change: 280, leave: 190, glow: 0.9, glowMs: 800 },
};

/** More objects than this in one change fade in together, with no bounce: a ripple, not a parade. */
export const BIG_BATCH = 6;
/** The longest a big batch takes to start its last object. */
const RIPPLE_MS = 260;
/** Not zero: an object scaled to nothing has a matrix that cannot be inverted, which upsets ray casts. */
const TINY = 0.001;

/** Where a drawn object is and what color it has. */
export interface Pose {
  readonly position: Vector3;
  readonly quaternion: Quaternion;
  readonly scale: Vector3;
  readonly color: Color | undefined;
}

export function poseOf(holder: Object3D, material?: MeshStandardMaterial): Pose {
  return { position: holder.position.clone(), quaternion: holder.quaternion.clone(), scale: holder.scale.clone(), color: material?.color.clone() };
}

/** What one change is part of: how it is shown, and how many objects change with it. */
export interface EffectOptions {
  readonly style: EffectStyle;
  /** True when the user has asked their system for less motion: nothing travels or grows, the glow stays. */
  readonly still: boolean;
  /** How many objects this change adds, removes or alters. */
  readonly count: number;
  /** This object's place among the ones being added, for the ripple. */
  readonly index?: number;
}

interface Motion {
  readonly holder: Object3D;
  readonly material: MeshStandardMaterial | undefined;
  readonly from: Pose;
  readonly to: Pose;
  readonly start: number;
  readonly ms: number;
  readonly kind: "enter" | "change" | "leave";
  readonly bounce: number;
  /** For an object that is leaving: called when it has gone, to throw it away. */
  readonly done?: () => void;
}

interface Glowing {
  readonly holder: Object3D;
  readonly start: number;
  readonly ms: number;
  readonly peak: number;
  readonly pale: boolean;
}

/** One glow to draw this frame. `pale` marks an object that is leaving. */
export interface Glow {
  readonly meshes: Mesh[];
  readonly strength: number;
  readonly pale: boolean;
}

const outCubic = (t: number): number => 1 - (1 - t) ** 3;
const inCubic = (t: number): number => t ** 3;
const back = (t: number, s: number): number => 1 + (s + 1) * (t - 1) ** 3 + s * (t - 1) ** 2;
const clamp01 = (t: number): number => Math.min(1, Math.max(0, t));

export class ChangeEffects {
  private motions = new Map<Object3D, Motion>();
  private glows: Glowing[] = [];
  /** The time of the last `step`, so that `atRest` can put things back where they were. */
  private now = 0;

  /** Whether anything is still moving or glowing. */
  get active(): boolean {
    return this.motions.size > 0 || this.glows.length > 0;
  }

  /** A new object: it grows from nothing at the place the document gives it. */
  enter(holder: Object3D, material: MeshStandardMaterial | undefined, now: number, options: EffectOptions): void {
    if (options.style === "none") return;
    const timing = TIMINGS[options.style];
    const big = options.count > BIG_BATCH;
    const index = options.index ?? 0;
    const delay = big ? index * Math.min(30, RIPPLE_MS / options.count) : index * 70;
    this.glow(holder, big ? timing.glow * 0.5 : timing.glow, timing.glowMs, now + delay, false);
    if (options.still) return;
    const to = poseOf(holder, material);
    const from = { ...to, scale: to.scale.clone().multiplyScalar(TINY) };
    this.start({ holder, material, from, to, start: now + delay, ms: big ? Math.min(timing.enter, 220) : timing.enter, kind: "enter", bounce: big ? 0 : timing.bounce });
  }

  /**
   * An object the document changed. `before` is how it was drawn a moment ago, which is not
   * always where the document had it: a change that arrives mid-effect takes over from there.
   */
  change(holder: Object3D, material: MeshStandardMaterial | undefined, before: Pose, now: number, options: EffectOptions): void {
    if (options.style === "none") return this.forget(holder);
    const timing = TIMINGS[options.style];
    this.glow(holder, options.count > BIG_BATCH ? timing.glow * 0.5 : timing.glow, timing.glowMs, now, false);
    const to = poseOf(holder, material);
    // A new material (the shape was replaced) has no earlier color to ease from.
    const from = { ...before, color: to.color && before.color ? before.color : to.color };
    if (options.still || samePose(from, to)) return this.forget(holder);
    this.start({ holder, material, from, to, start: now, ms: timing.change, kind: "change", bounce: 0 });
  }

  /** An object the document no longer has. It shrinks away, then `done` is called to discard it. */
  leave(holder: Object3D, now: number, options: EffectOptions, done: () => void): void {
    if (options.style === "none" || options.still) {
      this.forget(holder);
      return done();
    }
    const timing = TIMINGS[options.style];
    this.glows = this.glows.filter((glow) => glow.holder !== holder);
    this.glow(holder, timing.glow * 0.7, timing.leave * 1.2, now, true);
    const from = poseOf(holder);
    this.start({ holder, material: undefined, from, to: { ...from, scale: from.scale.clone().multiplyScalar(TINY) }, start: now, ms: timing.leave, kind: "leave", bounce: 0, done });
  }

  /** Moves everything to where it should be at `now`. Returns whether anything is still going. */
  step(now: number): boolean {
    this.now = now;
    for (const motion of [...this.motions.values()]) {
      const raw = clamp01((now - motion.start) / motion.ms);
      draw(motion, raw);
      if (raw < 1) continue;
      this.motions.delete(motion.holder);
      motion.done?.();
    }
    this.glows = this.glows.filter((glow) => now < glow.start + glow.ms);
    return this.active;
  }

  /** The glows to draw now. */
  glowing(): Glow[] {
    const glows: Glow[] = [];
    for (const glow of this.glows) {
      if (this.now < glow.start || !shown(glow.holder)) continue;
      const strength = glow.peak * (1 - outCubic(clamp01((this.now - glow.start) / glow.ms)));
      if (strength < 0.01) continue;
      const meshes: Mesh[] = [];
      glow.holder.traverse((object) => {
        if ((object as Mesh).isMesh) meshes.push(object as Mesh);
      });
      if (meshes.length > 0) glows.push({ meshes, strength, pale: glow.pale });
    }
    return glows;
  }

  /**
   * Runs `work` with every object drawn as the document has it: effects finished, and what
   * is leaving already gone. Afterwards the effects carry on from where they were.
   */
  atRest<T>(work: () => T): T {
    if (this.motions.size === 0) return work();
    const leaving: Object3D[] = [];
    for (const motion of this.motions.values()) {
      if (motion.kind === "leave") {
        if (motion.holder.visible) leaving.push(motion.holder);
        motion.holder.visible = false;
      } else draw(motion, 1);
    }
    try {
      return work();
    } finally {
      for (const holder of leaving) holder.visible = true;
      for (const motion of this.motions.values()) draw(motion, clamp01((this.now - motion.start) / motion.ms));
    }
  }

  /** Finishes everything at once: before a game takes the objects over, or when the view goes away. */
  settle(): void {
    for (const motion of [...this.motions.values()]) {
      draw(motion, 1);
      this.motions.delete(motion.holder);
      motion.done?.();
    }
    this.glows = [];
  }

  /** Drops the effects of an object that is being thrown away or placed by other means. */
  forget(holder: Object3D): void {
    this.motions.delete(holder);
  }

  private start(motion: Motion): void {
    this.motions.set(motion.holder, motion);
    // Drawn where it starts from straight away, so no frame shows it already arrived.
    draw(motion, clamp01((this.now - motion.start) / motion.ms));
  }

  private glow(holder: Object3D, peak: number, ms: number, start: number, pale: boolean): void {
    if (peak <= 0 || ms <= 0) return;
    this.glows = this.glows.filter((glow) => glow.holder !== holder);
    this.glows.push({ holder, start, ms, peak, pale });
  }
}

/** Puts one object where its motion has it at `raw`, from 0 at the start to 1 at the end. */
function draw(motion: Motion, raw: number): void {
  const { holder, from, to } = motion;
  // The place never overshoots, so nothing dips through the ground; only the size may bounce.
  const travel = motion.kind === "leave" ? inCubic(raw) : outCubic(raw);
  const size = motion.kind === "enter" && motion.bounce > 0 ? back(raw, motion.bounce) : travel;
  holder.position.lerpVectors(from.position, to.position, travel);
  holder.quaternion.slerpQuaternions(from.quaternion, to.quaternion, travel);
  holder.scale.lerpVectors(from.scale, to.scale, size);
  if (motion.material && from.color && to.color) motion.material.color.lerpColors(from.color, to.color, travel);
}

function samePose(a: Pose, b: Pose): boolean {
  const sameColor = a.color === undefined || b.color === undefined ? a.color === b.color : a.color.equals(b.color);
  return sameColor && a.position.equals(b.position) && a.scale.equals(b.scale) && Math.abs(a.quaternion.dot(b.quaternion)) > 0.999999;
}

function shown(object: Object3D): boolean {
  for (let current: Object3D | null = object; current; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}
