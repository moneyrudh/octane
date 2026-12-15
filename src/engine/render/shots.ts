// Pictures of the scene taken for the agent, so it can see what it built. This file is only
// the names and shapes involved; the drawing is in Viewport.ts.

import type { Vec3 } from "../scene/doc";

/**
 * Where a picture is taken from. "current" is exactly what the user is looking at. The
 * others frame what is asked for from a fixed side: "front" stands on the +Z side looking
 * towards -Z, so +X is to the right in it, and "corner" looks down from the front right.
 */
export const VIEW_NAMES = ["current", "corner", "front", "back", "left", "right", "top"] as const;
export type ViewName = (typeof VIEW_NAMES)[number];

/** For each named side, the direction from what is looked at to the camera. The sides are raised a little, so the ground reads as ground. */
export const VIEW_DIRECTIONS: Record<Exclude<ViewName, "current">, Vec3> = {
  corner: [1, 0.8, 1],
  front: [0, 0.25, 1],
  back: [0, 0.25, -1],
  left: [-1, 0.25, 0],
  right: [1, 0.25, 0],
  top: [0, 1, 0],
};

export interface Shot {
  readonly view: ViewName;
  readonly mediaType: "image/jpeg";
  /** The picture in base64. */
  readonly data: string;
  /** Where the camera stood, and the point it looked at. */
  readonly eye: Vec3;
  readonly target: Vec3;
}
