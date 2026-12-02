// The kinds of thing a scene can hold: the icon for each, and the menu that adds them.

import type { PrimitiveShape, SceneNode } from "../../engine/scene/doc";
import type { Editor } from "../store";
import { importFromDisk } from "./files";
import { BoxIcon, BulbIcon, ConeIcon, CylinderIcon, EmptyIcon, ImportIcon, ModelIcon, PlaneIcon, SphereIcon, SunIcon, TorusIcon } from "./icons";
import type { MenuEntry } from "./Menu";

export const SHAPES: readonly { value: PrimitiveShape; label: string }[] = [
  { value: "box", label: "Box" },
  { value: "sphere", label: "Sphere" },
  { value: "cylinder", label: "Cylinder" },
  { value: "cone", label: "Cone" },
  { value: "torus", label: "Torus" },
  { value: "plane", label: "Plane" },
];

export function ShapeIcon({ shape }: { shape: PrimitiveShape }) {
  if (shape === "box") return <BoxIcon />;
  if (shape === "sphere") return <SphereIcon />;
  if (shape === "cylinder") return <CylinderIcon />;
  if (shape === "cone") return <ConeIcon />;
  if (shape === "torus") return <TorusIcon />;
  return <PlaneIcon />;
}

export function NodeIcon({ node }: { node: SceneNode }) {
  if (node.light) return node.light.type === "directional" ? <SunIcon /> : <BulbIcon />;
  if (node.mesh?.type === "primitive") return <ShapeIcon shape={node.mesh.shape} />;
  if (node.mesh?.type === "model") return <ModelIcon />;
  return <EmptyIcon />;
}

/** Everything that can be added to a scene, as menu entries. */
export function addEntries(editor: Editor): MenuEntry[] {
  return [
    ...SHAPES.map((shape): MenuEntry => ({ label: shape.label, icon: <ShapeIcon shape={shape.value} />, onSelect: () => editor.addPrimitive(shape.value) })),
    "separator",
    { label: "Directional light", icon: <SunIcon />, onSelect: () => editor.addLight("directional") },
    { label: "Point light", icon: <BulbIcon />, onSelect: () => editor.addLight("point") },
    { label: "Empty", icon: <EmptyIcon />, onSelect: () => editor.addEmpty() },
    "separator",
    { label: "Import model…", icon: <ImportIcon />, onSelect: () => void importFromDisk(editor) },
  ];
}
