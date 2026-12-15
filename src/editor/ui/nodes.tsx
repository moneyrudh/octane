// The kinds of thing a scene can hold: the picture for each, and the menu that adds them.

import { DEFAULT_MATERIAL, type PrimitiveShape, type SceneNode } from "../../engine/scene/doc";
import { LIGHT_COLORS, SHAPE_COLORS } from "../palette";
import type { Editor } from "../store";
import { WORDS } from "../words";
import { importFromDisk } from "./files";
import { CameraIcon, GroupIcon, ImportIcon, ModelIcon, SunIcon } from "./icons";
import type { MenuEntry } from "./Menu";
import { Thumb } from "./thumbs";

export const SHAPE_ORDER: readonly PrimitiveShape[] = ["box", "sphere", "cylinder", "cone", "torus", "plane"];

export const SHAPES: readonly { value: PrimitiveShape; label: string }[] = SHAPE_ORDER.map((shape) => ({ value: shape, label: WORDS.shapes[shape] }));

/**
 * A small picture of an object: a shape in its own color and finish, a light in the color
 * it gives off, and an outline for a model or a group, which have no one shape.
 */
export function NodeThumb({ node, width, height }: { node: SceneNode; width: number; height: number }) {
  if (node.light?.type === "point") return <Thumb shape="sphere" color={node.light.color} glow width={width} height={height} />;
  if (node.mesh?.type === "primitive") {
    const material = node.material ?? DEFAULT_MATERIAL;
    return <Thumb shape={node.mesh.shape} color={material.color} roughness={material.roughness} metalness={material.metalness} width={width} height={height} />;
  }
  const size = Math.min(width, height) - 2;
  return (
    <span className="flex shrink-0 items-center justify-center text-dim" style={{ width, height, color: node.light?.color }}>
      {node.light ? <SunIcon size={size} /> : node.mesh ? <ModelIcon size={size} /> : node.camera ? <CameraIcon size={size} /> : <GroupIcon size={size} />}
    </span>
  );
}

/** Everything that can be added to a scene, as menu entries. */
export function addEntries(editor: Editor): MenuEntry[] {
  return [
    ...SHAPES.map((shape): MenuEntry => ({ label: shape.label, icon: <Thumb shape={shape.value} color={SHAPE_COLORS[shape.value]} width={18} height={16} />, onSelect: () => editor.addPrimitive(shape.value) })),
    "separator",
    { label: WORDS.lights.directional, icon: <SunIcon />, onSelect: () => editor.addLight("directional") },
    { label: WORDS.lights.point, icon: <Thumb shape="sphere" color={LIGHT_COLORS.point} glow width={18} height={16} />, onSelect: () => editor.addLight("point") },
    { label: WORDS.group, icon: <GroupIcon />, onSelect: () => editor.addEmpty() },
    { label: WORDS.camera, icon: <CameraIcon />, onSelect: () => editor.addCamera() },
    "separator",
    { label: "Import model…", icon: <ImportIcon />, onSelect: () => void importFromDisk(editor) },
  ];
}
