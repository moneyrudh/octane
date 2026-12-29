// The panel on the right: the details of whatever is selected, or of the scene itself when
// nothing is. Every field writes straight to the scene through a command.

import { BODY_TYPES, DEFAULT_BODY, DEFAULT_GRAVITY, DEFAULT_MATERIAL, findNode, MAX_SCRIPTS, type Body, type Light, type Material, type SceneNode, type Transform, type Vec3 } from "../../engine/scene/doc";
import { useEditor, useEditorState } from "../hooks";
import { FINISH_ORDER, finishOf, FINISHES, SWATCHES } from "../palette";
import type { Editor } from "../store";
import { WORDS } from "../words";
import { IconButton, SEGMENT, SEGMENT_BASE, SEGMENTS } from "./buttons";
import { ColorField, LABEL, NAME_FIELD, NumberField, ScrubLabel, SelectField, Slider, Switch, TextField } from "./fields";
import { CloseIcon, CodeIcon, EyeIcon, EyeOffIcon, PlusIcon, TrashIcon } from "./icons";
import { DELETE, MOD, SHIFT } from "./keys";
import { MenuButton } from "./Menu";
import { NodeThumb, SHAPES } from "./nodes";
import { Row, Section } from "./panels";
import { openScript } from "./ScriptEditor";

const PANEL = "flex flex-col gap-3.5 px-3.5 pt-3 pb-3.5";
const TITLE = "font-display text-[15px]/[1.2] font-bold";

export function Inspector() {
  const scene = useEditorState((state) => state.scene);
  const selection = useEditorState((state) => state.selection);
  const node = selection.length === 1 ? findNode(scene, selection[0]!) : undefined;

  if (node) return <NodeInspector key={node.id} node={node} />;
  if (selection.length > 1) {
    return (
      <div className="flex flex-col gap-1.5 px-3.5 py-4">
        <p className={TITLE}>{selection.length} objects selected</p>
        <p className="text-[13.5px] text-dim">Move, rotate and scale them together in the view.</p>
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
  const finish = finishOf(material);
  const setMaterial = (part: Partial<Material>) => editor.updateNode(node.id, { material: { ...material, ...part } }, `Change material of ${node.name}`);
  const setLight = (part: Partial<Light>) => light && editor.updateNode(node.id, { light: { ...light, ...part } }, `Change light of ${node.name}`);
  const { properties } = WORDS;
  // What the agent has touched in the turn that is running is its own until the turn ends: it can be read here, not changed.
  const locked = useEditorState((state) => state.locks.size > 0 && editor.isLocked(node.id));

  return (
    <div className={`${PANEL} ${locked ? "opacity-70" : ""}`} inert={locked}>
      {locked && <p className="rounded-lg bg-accent-soft px-2.5 py-2 text-[12.5px]/[1.35] font-semibold text-accent-text">The agent is working on this. It unlocks when the agent finishes.</p>}
      <div className="flex items-center gap-1.5">
        <NodeThumb node={node} width={28} height={26} />
        <TextField label="Name" value={node.name} onCommit={(name) => editor.rename(node.id, name)} className={`${NAME_FIELD} ${TITLE} min-w-0 flex-1 bg-inset`} />
        <IconButton label={node.visible ? "Hide" : "Show"} active={!node.visible} align="end" onClick={() => editor.setVisible([node.id], !node.visible)}>
          {node.visible ? <EyeIcon /> : <EyeOffIcon />}
        </IconButton>
        <IconButton label="Delete" keys={DELETE} align="end" onClick={() => editor.deleteSelection()}>
          <TrashIcon />
        </IconButton>
      </div>

      <Section title={properties.transform}>
        <div className="grid grid-cols-[58px_repeat(3,minmax(0,1fr))] items-center gap-x-1.5 gap-y-[5px]">
          <VectorRow node={node} part="position" label={properties.position} step={0.1} verb={WORDS.verbs.move} />
          <VectorRow node={node} part="rotation" label={properties.rotation} step={1} verb={WORDS.verbs.rotate} />
          <VectorRow node={node} part="scale" label={properties.scale} step={0.05} verb={WORDS.verbs.scale} />
        </div>
      </Section>

      {mesh?.type === "primitive" && (
        <>
          <Section title={properties.shape}>
            <SelectField label={properties.shape} value={mesh.shape} options={SHAPES} onChange={(shape) => editor.updateNode(node.id, { mesh: { type: "primitive", shape } }, `Change shape of ${node.name}`)} />
          </Section>
          <Section title={properties.color}>
            <div className="flex flex-wrap gap-1.5">
              {SWATCHES.map((swatch) => (
                <button
                  key={swatch.color}
                  type="button"
                  title={swatch.name}
                  aria-label={swatch.name}
                  aria-pressed={material.color === swatch.color}
                  onClick={() => setMaterial({ color: swatch.color })}
                  style={{ background: swatch.color }}
                  className="size-[22px] rounded-full border border-edge aria-pressed:shadow-[0_0_0_2px_var(--color-panel),0_0_0_4px_var(--color-ink)]"
                />
              ))}
            </div>
            <div className="flex">
              <ColorField label={properties.color} value={material.color} onChange={(color) => setMaterial({ color })} {...gesture(editor)} />
            </div>
          </Section>
          <Section title={properties.finish}>
            <div className={`${SEGMENTS} grid grid-cols-4`}>
              {FINISH_ORDER.map((name) => (
                <button key={name} type="button" aria-pressed={finish === name} onClick={() => setMaterial(FINISHES[name])} className={`${SEGMENT_BASE} flex-col gap-[5px] px-0.5 pt-[7px] pb-1.5 text-[12px]/none`}>
                  <span className="finish-dot" data-finish={name} />
                  {WORDS.finishes[name]}
                </button>
              ))}
            </div>
            <Slider label={properties.roughness} value={material.roughness} onChange={(roughness) => setMaterial({ roughness })} {...gesture(editor)} />
            <Slider label={properties.metalness} value={material.metalness} onChange={(metalness) => setMaterial({ metalness })} {...gesture(editor)} />
          </Section>
        </>
      )}

      {mesh?.type === "model" && (
        <Section title={WORDS.model}>
          <Row label={assets[mesh.asset]?.type === "code" ? "Built by" : "File"}>
            <span className="min-w-0 flex-1 truncate text-dim">{assets[mesh.asset]?.type === "code" ? WORDS.panels.agent : (assets[mesh.asset]?.name ?? "Missing")}</span>
          </Row>
        </Section>
      )}

      {light && (
        <Section title={properties.light}>
          <div role="group" aria-label={properties.kind} className={`${SEGMENTS} grid grid-cols-2`}>
            {(["directional", "point"] as const).map((type) => (
              <button key={type} type="button" aria-pressed={light.type === type} onClick={() => setLight({ type })} className={`${SEGMENT} px-[9px] py-1.5`}>
                {WORDS.lights[type]}
              </button>
            ))}
          </div>
          <Row label={properties.color}>
            <ColorField label="Light color" value={light.color} onChange={(color) => setLight({ color })} {...gesture(editor)} />
          </Row>
          <ScalarRow label={properties.intensity} value={light.intensity} step={0.1} min={0} onChange={(intensity) => setLight({ intensity })} />
          <Row label={properties.shadows}>
            <Switch label="Cast shadows" on={light.castShadow} onChange={(castShadow) => setLight({ castShadow })} />
          </Row>
        </Section>
      )}

      {node.camera && (
        <Section title={WORDS.camera}>
          <Slider label={properties.fov} value={node.camera.fov} min={10} max={120} step={1} onChange={(fov) => editor.updateNode(node.id, { camera: { fov } }, `Change view angle of ${node.name}`)} {...gesture(editor)} />
          <p className="text-[12.5px]/[1.35] text-dim">The game is seen through this. It looks the way the marker opens.</p>
        </Section>
      )}

      {!light && !node.camera && <PhysicsSection node={node} />}
      <ScriptsSection node={node} />
    </div>
  );
}

/** Whether an object takes part in physics when the game is played, and how. */
function PhysicsSection({ node }: { node: SceneNode }) {
  const editor = useEditor();
  const { body } = node;
  const { properties, bodies } = WORDS;
  const setBody = (part: Partial<Body>) => editor.updateNode(node.id, { body: { ...(body ?? DEFAULT_BODY), ...part } }, `Change physics of ${node.name}`);
  return (
    <Section title={properties.physics}>
      <div role="group" aria-label={properties.physics} className={`${SEGMENTS} grid grid-cols-4`}>
        {(["none", ...BODY_TYPES] as const).map((type) => (
          <button
            key={type}
            type="button"
            title={BODY_HINTS[type]}
            aria-pressed={(body?.type ?? "none") === type}
            onClick={() => (type === "none" ? editor.updateNode(node.id, { body: null }, `Remove physics from ${node.name}`) : setBody({ type }))}
            className={`${SEGMENT_BASE} px-1 py-1.5 text-[12px]/none`}
          >
            {bodies[type]}
          </button>
        ))}
      </div>
      {body && (
        <>
          <Slider label={properties.friction} value={body.friction} min={0} max={2} step={0.05} onChange={(friction) => setBody({ friction })} {...gesture(editor)} />
          <Slider label={properties.bounce} value={body.bounce} min={0} max={1} step={0.05} onChange={(bounce) => setBody({ bounce })} {...gesture(editor)} />
          <div className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-[12.5px]/none font-semibold" title="Things pass through it, and its scripts are told what touched it">
              {properties.sensor}
            </span>
            <Switch label={properties.sensor} on={body.sensor} onChange={(sensor) => setBody({ sensor })} />
          </div>
          {body.type === "dynamic" && (
            <div className="flex items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-[12.5px]/none font-semibold" title="It never tips over, as a character should not">
                {properties.upright}
              </span>
              <Switch label={properties.upright} on={body.lockRotation} onChange={(lockRotation) => setBody({ lockRotation })} />
            </div>
          )}
        </>
      )}
    </Section>
  );
}

const BODY_HINTS: Record<Body["type"] | "none", string> = {
  none: "Takes no part in physics: things pass through it",
  static: "Never moves: ground, walls, platforms",
  dynamic: "Falls, is pushed and collides",
  kinematic: "Moved only by its script, and pushes other things aside",
};

/** The scripts an object runs when the game is played. */
function ScriptsSection({ node }: { node: SceneNode }) {
  const editor = useEditor();
  const assets = useEditorState((state) => state.scene.assets);
  const attached = node.scripts ?? [];
  const others = Object.values(assets).filter((asset) => asset.type === "script" && !attached.some((use) => use.asset === asset.id));
  const full = attached.length >= MAX_SCRIPTS;
  return (
    <Section title={WORDS.properties.scripts}>
      {attached.map((use) => {
        const settings = Object.entries(use.props).map(([key, value]) => `${key}: ${String(value)}`).join(", ");
        return (
          <div key={use.asset} className="group flex min-h-[30px] items-center gap-2 rounded-lg bg-inset py-[3px] pr-1 pl-2 text-[13px]/[1.2] font-semibold">
            <span className="text-dim">
              <CodeIcon />
            </span>
            <button type="button" className="min-w-0 flex-1 truncate text-left hover:text-accent-text" title="Open the script" onClick={() => openScript(use.asset)}>
              {assets[use.asset]?.name ?? "Missing"}
              {settings !== "" && <span className="pl-2 font-mono text-[11px] font-medium text-dim">{settings}</span>}
            </button>
            <button type="button" aria-label={`Remove ${assets[use.asset]?.name ?? "script"} from ${node.name}`} className="flex size-6 shrink-0 items-center justify-center rounded-md text-dim hover:text-danger" onClick={() => editor.detachScript(node.id, use.asset)}>
              <CloseIcon size={14} />
            </button>
          </div>
        );
      })}
      {!full && (
        <MenuButton
          label="Add a script"
          className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-edge px-2.5 py-[7px] text-[12.5px]/none font-semibold text-dim transition-colors hover:bg-inset hover:text-ink aria-expanded:bg-inset aria-expanded:text-ink"
          entries={[
            {
              label: "New script",
              icon: <PlusIcon />,
              onSelect: () => {
                const id = editor.addScript(node.id);
                if (id) openScript(id);
              },
            },
            ...(others.length > 0 ? (["separator"] as const) : []),
            ...others.map((asset) => ({ label: asset.name, icon: <CodeIcon />, onSelect: () => editor.attachScript(node.id, asset.id) })),
          ]}
        >
          <PlusIcon size={14} />
          Add a script
        </MenuButton>
      )}
    </Section>
  );
}

const AXES = [
  { name: "X", color: "text-axis-x" },
  { name: "Y", color: "text-axis-y" },
  { name: "Z", color: "text-axis-z" },
] as const;

/** One of position, rotation and scale: a label and three numbers, as four cells of the grid around it. */
function VectorRow({ node, part, label, step, verb }: { node: SceneNode; part: keyof Transform; label: string; step: number; verb: string }) {
  const editor = useEditor();
  const vector = node.transform[part];
  return (
    <>
      <span className={LABEL}>{label}</span>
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
    </>
  );
}

/** A single number. Its label can be dragged sideways to change it. */
function ScalarRow({ label, ...options }: { label: string; value: number; step: number; min?: number; max?: number; onChange: (value: number) => void }) {
  const editor = useEditor();
  return (
    <div className="flex items-center gap-1.5">
      <ScrubLabel {...options} {...gesture(editor)}>
        {label}
      </ScrubLabel>
      <NumberField label={label} {...options} {...gesture(editor)} />
    </div>
  );
}

/** What the panel shows while nothing is selected: the settings of the scene as a whole. */
function SceneInspector() {
  const editor = useEditor();
  const environment = useEditorState((state) => state.scene.environment);
  const { ambient } = environment;
  const { properties } = WORDS;

  return (
    <div className={PANEL}>
      <p className="text-[13.5px] text-dim">Nothing selected. Click an object to edit it.</p>
      <Section title={properties.background}>
        <div className="flex">
          <ColorField label={properties.background} value={environment.background} onChange={(background) => editor.updateScene({ environment: { background } }, "Change background")} {...gesture(editor)} />
        </div>
      </Section>
      <Section title={properties.ambient}>
        <Row label={properties.color}>
          <ColorField
            label="Ambient color"
            value={ambient.color}
            onChange={(color) => editor.updateScene({ environment: { ambient: { ...ambient, color } } }, "Change ambient light")}
            {...gesture(editor)}
          />
        </Row>
        <ScalarRow
          label={properties.intensity}
          value={ambient.intensity}
          step={0.05}
          min={0}
          onChange={(intensity) => editor.updateScene({ environment: { ambient: { ...ambient, intensity } } }, "Change ambient light")}
        />
      </Section>
      <Section title={WORDS.play.game}>
        <ScalarRow
          label={properties.gravity}
          value={environment.gravity ?? DEFAULT_GRAVITY}
          step={0.1}
          min={0}
          max={100}
          onChange={(gravity) => editor.updateScene({ environment: { gravity } }, "Change gravity")}
        />
      </Section>
      <Shortcuts />
    </div>
  );
}

const SHORTCUTS: readonly (readonly [string, string])[] = [
  ["Look around", "Drag"],
  ["Pan", "Right-drag"],
  ["Zoom", "Scroll"],
  ["Select, move, rotate, scale", "Q W E R"],
  ["Frame selection", "F"],
  ["Duplicate", `${MOD}D`],
  ["Delete", DELETE],
  ["Undo, redo", `${MOD}Z  ${SHIFT}${MOD}Z`],
  ["Play, stop", `${MOD}Enter  Esc`],
];

function Shortcuts() {
  return (
    <Section title="Shortcuts">
      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-[12.5px]/[1.3]">
        {SHORTCUTS.map(([what, keys]) => (
          <div key={what} className="contents">
            <dt>{what}</dt>
            <dd className="text-right font-mono text-[11.5px] whitespace-pre text-dim">{keys}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}
