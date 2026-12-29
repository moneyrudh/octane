// How an object looks while the agent holds it: a thin line of light climbs it from the ground
// to its top, again and again, with the accent color trailing below the line and fading out at
// the object's foot. An object that is still only a preview is also slightly see-through.
// The look was agreed in docs/design/change-effects.html ("Scan line").
//
// Like the effects in effects.ts this is in the view only. The object's own materials are
// never changed: while it is held, its meshes are drawn with copies that carry the scan, and
// the originals are put back when it is let go. Pictures for the agent are taken with the
// originals in place (`atRest`).

import { Box3, Color, type Material, type Mesh, type MeshStandardMaterial, type Object3D } from "three";

/** Milliseconds for one pass of the line, the rest before the next included. */
const CYCLE_MS = 2600;
/** The part of a cycle the line spends climbing. */
const CLIMB = 0.72;
/** Milliseconds for the look to fade once an object is let go. */
const RELEASE_MS = 450;
/** How solid a preview is drawn: 1 is solid. */
const PREVIEW_OPACITY = 0.7;
/** How strong the accent is below the line, 0 to 1. */
const TRAIL = 0.5;

/** What an object is held as. A preview is not in the document yet. */
export interface Hold {
  readonly preview: boolean;
}

interface Scan {
  readonly y: { value: number };
  readonly base: { value: number };
  readonly on: { value: number };
}

interface Swap {
  readonly mesh: Mesh;
  readonly original: Material | Material[];
  readonly copies: Material[];
}

interface Held {
  readonly holder: Object3D;
  readonly scan: Scan;
  /** Where in its cycle this object's line starts, so that many objects do not move as one. */
  readonly phase: number;
  swaps: Swap[];
  preview: boolean;
  opacity: number;
  /** When it was let go. Undefined while it is held. */
  released: number | undefined;
}

export class HeldLook {
  private held = new Map<Object3D, Held>();
  private readonly color: { value: Color };
  private readonly box = new Box3();
  private last = 0;

  /** @param color the color of the trail: the editor's accent. */
  constructor(color: string) {
    this.color = { value: new Color(color) };
  }

  get active(): boolean {
    return this.held.size > 0;
  }

  /** Sets which objects are held. One that is no longer listed fades back to how it really looks. */
  set(holders: ReadonlyMap<Object3D, Hold>, now: number): void {
    for (const [holder, hold] of holders) {
      const held = this.held.get(holder);
      if (held) {
        held.preview = hold.preview;
        held.released = undefined;
      } else {
        const scan = { y: { value: 0 }, base: { value: 0 }, on: { value: 0 } };
        this.held.set(holder, { holder, scan, phase: Math.random() * CYCLE_MS, swaps: [], preview: hold.preview, opacity: hold.preview ? PREVIEW_OPACITY : 1, released: undefined });
      }
    }
    for (const held of this.held.values()) {
      if (!holders.has(held.holder)) held.released ??= now;
    }
  }

  /**
   * Draws the held objects as they should look at `now`. With `still`, for someone who asked
   * for less motion, there is no moving line. Returns whether anything is held.
   */
  step(now: number, still: boolean): boolean {
    const elapsed = Math.min(now - this.last, 100);
    this.last = now;
    for (const held of [...this.held.values()]) {
      const fading = held.released === undefined ? 1 : 1 - Math.min(1, (now - held.released) / RELEASE_MS);
      if (fading === 0 || !attached(held.holder)) {
        this.release(held);
        continue;
      }
      this.cover(held);

      // One pass: the line eases off the ground and into the top, then rests a moment.
      const pass = Math.min(1, (((now + held.phase) % CYCLE_MS) / CYCLE_MS) / CLIMB);
      const climb = pass * pass * (3 - 2 * pass);
      this.box.setFromObject(held.holder);
      const height = this.box.isEmpty() ? 0 : this.box.max.y - this.box.min.y;
      held.scan.base.value = this.box.isEmpty() ? 0 : this.box.min.y;
      held.scan.y.value = held.scan.base.value - 0.03 + climb * (height + 0.06);
      held.scan.on.value = still ? 0 : fading * Math.min(1, pass * 7) * Math.min(1, (1 - pass) * 5);

      const solid = held.preview && held.released === undefined ? PREVIEW_OPACITY : 1;
      held.opacity += (solid - held.opacity) * (1 - Math.exp(-elapsed / 90));
      for (const swap of held.swaps) {
        const originals = Array.isArray(swap.original) ? swap.original : [swap.original];
        swap.copies.forEach((copy, index) => follow(copy, originals[index]!, held.opacity));
      }
    }
    return this.active;
  }

  /**
   * Runs `work` with every held object drawn with its own materials, and the previews, which
   * are not in the document, out of the picture.
   */
  atRest<T>(work: () => T): T {
    if (this.held.size === 0) return work();
    const hidden: Object3D[] = [];
    for (const held of this.held.values()) {
      for (const swap of held.swaps) swap.mesh.material = swap.original;
      if (held.preview && held.released === undefined && held.holder.visible) {
        held.holder.visible = false;
        hidden.push(held.holder);
      }
    }
    try {
      return work();
    } finally {
      for (const holder of hidden) holder.visible = true;
      for (const held of this.held.values()) {
        for (const swap of held.swaps) swap.mesh.material = swap.copies.length === 1 && !Array.isArray(swap.original) ? swap.copies[0]! : swap.copies;
      }
    }
  }

  /** Lets go of everything at once. */
  settle(): void {
    for (const held of [...this.held.values()]) this.release(held);
  }

  /** Gives the object's meshes their copies. Called every frame, since a model may finish loading while it is held. */
  private cover(held: Held): void {
    held.holder.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh || mesh.userData.held !== undefined) return;
      const original = mesh.material;
      const copies = (Array.isArray(original) ? original : [original]).map((material) => scanning(material, held.scan, this.color));
      mesh.material = Array.isArray(original) ? copies : copies[0]!;
      mesh.userData.held = true;
      held.swaps.push({ mesh, original, copies });
    });
  }

  private release(held: Held): void {
    for (const swap of held.swaps) {
      swap.mesh.material = swap.original;
      delete swap.mesh.userData.held;
      for (const copy of swap.copies) copy.dispose();
    }
    this.held.delete(held.holder);
  }
}

/** A copy of a material that also draws the scan. */
function scanning(material: Material, scan: Scan, color: { value: Color }): Material {
  const copy = material.clone();
  // The scan is written for the standard material, which every shape and model here uses. Anything else is only copied.
  if (!(material as MeshStandardMaterial).isMeshStandardMaterial) return copy;
  copy.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uScanY: scan.y, uScanBase: scan.base, uScanOn: scan.on, uScanColor: color });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying float vScanY;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvScanY = (modelMatrix * vec4(transformed, 1.0)).y;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vScanY;\nuniform float uScanY;\nuniform float uScanBase;\nuniform float uScanOn;\nuniform vec3 uScanColor;")
      .replace(
        "#include <emissivemap_fragment>",
        /* glsl */ `#include <emissivemap_fragment>
        // A thin, bright line, and below it everything the line has passed lit in the accent:
        // strongest just under the line, fading to nothing at the foot of the object. The light
        // is added, so the surface keeps its own color.
        float scanBelow = uScanY - vScanY;
        float scanCore = smoothstep(0.022, 0.0, abs(scanBelow));
        float scanSpan = max(uScanY - uScanBase, 0.001);
        float scanTrail = scanBelow > 0.0 ? pow(clamp((vScanY - uScanBase) / scanSpan, 0.0, 1.0), 1.5) : smoothstep(0.05, 0.0, -scanBelow) * 0.35;
        totalEmissiveRadiance += (mix(uScanColor, vec3(1.0), 0.45) * scanCore * 1.5 + uScanColor * scanTrail * ${TRAIL.toFixed(2)}) * uScanOn;
        diffuseColor.rgb = mix(diffuseColor.rgb, uScanColor, min(1.0, scanTrail * ${(TRAIL * 0.67).toFixed(3)}) * uScanOn);`,
      );
  };
  // One program for every scanning copy, and not the program of the material it was copied from.
  copy.customProgramCacheKey = () => "octane-scan";
  return copy;
}

/** Keeps a copy looking like the material it stands in for, which may be changed while the object is held. */
function follow(copy: Material, original: Material, opacity: number): void {
  const from = original as MeshStandardMaterial;
  const to = copy as MeshStandardMaterial;
  if (from.isMeshStandardMaterial && to.isMeshStandardMaterial) {
    to.color.copy(from.color);
    to.roughness = from.roughness;
    to.metalness = from.metalness;
  }
  const seeThrough = opacity < 0.99;
  if (copy.transparent !== (seeThrough || original.transparent)) copy.needsUpdate = true;
  copy.transparent = seeThrough || original.transparent;
  copy.opacity = seeThrough ? original.opacity * opacity : original.opacity;
}

function attached(object: Object3D): boolean {
  let top = object;
  while (top.parent) top = top.parent;
  return (top as { isScene?: boolean }).isScene === true;
}
