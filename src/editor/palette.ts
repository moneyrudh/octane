// The colors and surface finishes the editor offers for objects. These are choices for
// what is in the scene; the colors of the editor itself are the tokens in index.css.

import type { Material, PrimitiveShape } from "../engine/scene/doc";

/** The quick colors in the inspector, in the order they are shown. */
export const SWATCHES: readonly { readonly name: string; readonly color: string }[] = [
  { name: "Red", color: "#e5484d" },
  { name: "Orange", color: "#ff8a3d" },
  { name: "Yellow", color: "#ffc531" },
  { name: "Lime", color: "#9bd23c" },
  { name: "Green", color: "#2fa36b" },
  { name: "Teal", color: "#1fb8b0" },
  { name: "Sky", color: "#5cc8ff" },
  { name: "Blue", color: "#3d8bfd" },
  { name: "Purple", color: "#8e63f2" },
  { name: "Pink", color: "#ff7ab8" },
  { name: "Brown", color: "#8a5a3c" },
  { name: "Cream", color: "#fff1d6" },
  { name: "Grey", color: "#9aa3b5" },
  { name: "Navy", color: "#2b2f45" },
];

/** The color a new shape starts with, so that the things on the Add shelf can be told apart at a glance. */
export const SHAPE_COLORS: Record<PrimitiveShape, string> = {
  box: "#3d8bfd",
  sphere: "#ffc531",
  cylinder: "#8e63f2",
  cone: "#1fb8b0",
  torus: "#ff7ab8",
  plane: "#9bd23c",
};

/** The color of the light a new sun and a new lamp give off. */
export const LIGHT_COLORS = { directional: "#fff4e0", point: "#ffd9a8" } as const;

export type Finish = "matte" | "satin" | "glossy" | "metal";

/** Named surfaces: each is a roughness and a metalness. The sliders under them reach everything in between. */
export const FINISHES: Record<Finish, Pick<Material, "roughness" | "metalness">> = {
  matte: { roughness: 0.9, metalness: 0 },
  satin: { roughness: 0.5, metalness: 0 },
  glossy: { roughness: 0.15, metalness: 0 },
  metal: { roughness: 0.3, metalness: 1 },
};

export const FINISH_ORDER: readonly Finish[] = ["matte", "satin", "glossy", "metal"];

/** The finish a material is set to exactly. Undefined once a slider has moved it off every one of them. */
export function finishOf(material: Material): Finish | undefined {
  return FINISH_ORDER.find((finish) => FINISHES[finish].roughness === material.roughness && FINISHES[finish].metalness === material.metalness);
}

/** What a shape added from the shelf is made of. */
export function newMaterial(shape: PrimitiveShape): Material {
  return { color: SHAPE_COLORS[shape], ...FINISHES.satin };
}
