// The panel on the right: the details of whatever is selected, or of the scene itself when
// nothing is. Every field writes straight to the scene through a command.

import { DEFAULT_MATERIAL, findNode, type Light, type Material, type SceneNode, type Transform, type Vec3 } from "../../engine/scene/doc";
import { useEditor, useEditorState } from "../hooks";
import type { Editor } from "../store";
import { ColorField, NumberField, ScrubLabel, SelectField, Switch, TextField } from "./fields";
import { EyeIcon, EyeOffIcon } from "./icons";
import { DELETE, MOD, SHIFT } from "./keys";
import { NodeIcon, SHAPES } from "./nodes";
import { Row, Section } from "./panels";

export function Inspector() {
  const scene = useEditorState((state) => state.scene);
  const selection = useEditorState((state) => state.selection);
  const node = selection.length === 1 ? findNode(scene, selection[0]!) : undefined;

  if (node) return <NodeInspector key={node.id} node={node} />;
  if (selection.length > 1) {
    return (
      <div className="px-3 py-3">
        <p>{selection.length} objects selected</p>
        <p className="mt-1 text-faint">Move, rotate and scale them together in the viewport.</p>
      </div>
    );
  }
  return <SceneInspector />;
}

/** The begin and end of a drag on a number or in a color picker: one undo step however long it lasts. */
function gesture(editor: Editor) {
  return { onBegin: () => editor.beginGesture(), onEnd: () => editor.endGesture() };
}

function NodeInspector({ node }: { node: SceneNode }) {
  const editor = useEditor();
  const assets = useEditorState((state) => state.scene.assets);
  const { mesh, light } = node;
  const material = node.material ?? DEFAULT_MATERIAL;
  const setMaterial = (part: Partial<Material>) => editor.updateNode(node.id, { material: { ...material, ...part } }, `Change material of ${node.name}`);
  const setLight = (part: Partial<Light>) => light && editor.updateNode(node.id, { light: { ...light, ...part } }, `Change light of ${node.name}`);

  return (
    <div>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2.5">
        <span className="text-accent">
          <NodeIcon node={node} />
        </span>
        <TextField
          label="Name"
          value={node.name}
          onCommit={(name) => editor.rename(node.id, name)}
          className="h-6 min-w-0 flex-1 rounded bg-raised px-2 font-medium ring-1 ring-transparent hover:bg-hover focus:bg-raised focus:ring-accent/60"
        />
        <button
          type="button"
          aria-label={node.visible ? "Hide" : "Show"}
          aria-pressed={!node.visible}
          className="flex size-6 shrink-0 items-center justify-center rounded text-dim hover:bg-hover hover:text-text"
          onClick={() => editor.setVisible([node.id], !node.visible)}
        >
          {node.visible ? <EyeIcon /> : <EyeOffIcon />}
        </button>
      </div>

      <Section title="Transform">
        <VectorRow node={node} part="position" label="Position" step={0.1} verb="Move" />
        <VectorRow node={node} part="rotation" label="Rotation" step={1} verb="Rotate" />
        <VectorRow node={node} part="scale" label="Scale" step={0.05} verb="Scale" />
      </Section>

      {mesh?.type === "primitive" && (
        <>
          <Section title="Shape">
            <Row label="Shape">
              <SelectField label="Shape" value={mesh.shape} options={SHAPES} onChange={(shape) => editor.updateNode(node.id, { mesh: { type: "primitive", shape } }, `Change shape of ${node.name}`)} />
            </Row>
          </Section>
          <Section title="Material">
            <Row label="Color">
              <ColorField label="Color" value={material.color} onChange={(color) => setMaterial({ color })} {...gesture(editor)} />
            </Row>
            <ScalarRow label="Roughness" value={material.roughness} step={0.01} min={0} max={1} bar onChange={(roughness) => setMaterial({ roughness })} />
            <ScalarRow label="Metalness" value={material.metalness} step={0.01} min={0} max={1} bar onChange={(metalness) => setMaterial({ metalness })} />
          </Section>
        </>
      )}

      {mesh?.type === "model" && (
        <Section title="Model">
          <Row label="File">
            <span className="min-w-0 flex-1 truncate">{assets[mesh.asset]?.name ?? "Missing"}</span>
          </Row>
        </Section>
      )}

      {light && (
        <Section title="Light">
          <Row label="Type">
            <SelectField
              label="Light type"
              value={light.type}
              options={[
                { value: "directional", label: "Directional" },
                { value: "point", label: "Point" },
              ]}
              onChange={(type) => setLight({ type })}
            />
          </Row>
          <Row label="Color">
            <ColorField label="Light color" value={light.color} onChange={(color) => setLight({ color })} {...gesture(editor)} />
          </Row>
          <ScalarRow label="Intensity" value={light.intensity} step={0.1} min={0} onChange={(intensity) => setLight({ intensity })} />
          <Row label="Shadows">
            <Switch label="Cast shadows" on={light.castShadow} onChange={(castShadow) => setLight({ castShadow })} />
          </Row>
        </Section>
      )}
    </div>
  );
}

const AXES = [
  { name: "X", color: "text-axis-x" },
  { name: "Y", color: "text-axis-y" },
  { name: "Z", color: "text-axis-z" },
] as const;

/** One of position, rotation and scale: three numbers side by side. */
function VectorRow({ node, part, label, step, verb }: { node: SceneNode; part: keyof Transform; label: string; step: number; verb: string }) {
  const editor = useEditor();
  const vector = node.transform[part];
  return (
    <Row label={label}>
      <div className="flex min-w-0 flex-1 gap-1">
        {AXES.map((axis, index) => (
          <NumberField
            key={axis.name}
            label={`${label} ${axis.name}`}
            prefix={axis.name}
            prefixClass={axis.color}
            value={vector[index]!}
            step={step}
            onChange={(value) => {
              const next = [...vector] as [number, number, number];
              next[index] = value;
              editor.updateNode(node.id, { transform: { [part]: next as Vec3 } }, `${verb} ${node.name}`);
            }}
            {...gesture(editor)}
          />
        ))}
      </div>
    </Row>
  );
}

/** A single number. Its label can be dragged sideways to change it. */
function ScalarRow({ label, bar, ...options }: { label: string; value: number; step: number; min?: number; max?: number; bar?: boolean; onChange: (value: number) => void }) {
  const editor = useEditor();
  return (
    <div className="flex items-center gap-2">
      <ScrubLabel {...options} {...gesture(editor)}>
        {label}
      </ScrubLabel>
      <NumberField label={label} bar={bar} {...options} {...gesture(editor)} />
    </div>
  );
}

function SceneInspector() {
  const editor = useEditor();
  const name = useEditorState((state) => state.scene.name);
  const environment = useEditorState((state) => state.scene.environment);
  const { ambient } = environment;

  return (
    <div>
      <Section title="Scene">
        <Row label="Name">
          <TextField
            label="Scene name"
            value={name}
            onCommit={(value) => editor.renameScene(value)}
            className="h-6 min-w-0 flex-1 rounded bg-raised px-2 ring-1 ring-transparent hover:bg-hover focus:bg-raised focus:ring-accent/60"
          />
        </Row>
        <Row label="Background">
          <ColorField label="Background" value={environment.background} onChange={(background) => editor.updateScene({ environment: { background } }, "Change background")} {...gesture(editor)} />
        </Row>
      </Section>
      <Section title="Ambient light">
        <Row label="Color">
          <ColorField
            label="Ambient color"
            value={ambient.color}
            onChange={(color) => editor.updateScene({ environment: { ambient: { ...ambient, color } } }, "Change ambient light")}
            {...gesture(editor)}
          />
        </Row>
        <ScalarRow
          label="Intensity"
          value={ambient.intensity}
          step={0.05}
          min={0}
          onChange={(intensity) => editor.updateScene({ environment: { ambient: { ...ambient, intensity } } }, "Change ambient light")}
        />
      </Section>
      <Shortcuts />
    </div>
  );
}

const SHORTCUTS: readonly (readonly [string, string])[] = [
  ["Orbit", "Drag"],
  ["Pan", "Right-drag"],
  ["Zoom", "Scroll"],
  ["Select, move, rotate, scale", "Q W E R"],
  ["Frame selection", "F"],
  ["Duplicate", `${MOD}D`],
  ["Delete", DELETE],
  ["Undo, redo", `${MOD}Z  ${SHIFT}${MOD}Z`],
];

function Shortcuts() {
  return (
    <div className="px-3 pt-2.5 pb-3">
      <h3 className="mb-2 text-[11px] font-medium tracking-wider text-faint uppercase">Shortcuts</h3>
      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-dim">
        {SHORTCUTS.map(([what, keys]) => (
          <div key={what} className="contents">
            <dt>{what}</dt>
            <dd className="text-right whitespace-pre text-faint">{keys}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
