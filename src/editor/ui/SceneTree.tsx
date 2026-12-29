// The list of what is in the scene: every node, indented under its parent. Click to select, drag to
// reorder or to put one node inside another, double-click to rename.

import { Fragment, useEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import { childrenOf, findNode, isSelfOrAncestor, topLevelOnly, type Scene, type SceneNode } from "../../engine/scene/doc";
import { useEditor, useEditorState } from "../hooks";
import type { Touch } from "../store";
import { TextField } from "./fields";
import { ChevronRight, EyeIcon, EyeOffIcon } from "./icons";
import { DELETE, isTyping, MOD } from "./keys";
import { Menu, type MenuEntry } from "./Menu";
import { WORDS } from "../words";
import { addEntries, NodeThumb } from "./nodes";
import { PanelHeader } from "./panels";

/** Marks a drag that carries the selected nodes. */
const NODE_DRAG = "application/x-octane-nodes";
const INDENT = 16;

interface TreeRow {
  readonly node: SceneNode;
  readonly depth: number;
  /** Has children, and they are showing. */
  readonly open: boolean;
  /** Hidden in the scene, itself or through a parent. */
  readonly hidden: boolean;
}

/** Where a drag would put the nodes, and where to draw the mark that says so. */
interface DropTarget {
  readonly parent: string | null;
  readonly before: string | null;
  /** The row under the pointer. `null` for the empty space under the last row. */
  readonly row: string | null;
  readonly zone: "before" | "inside" | "after";
}

/** The rows on show, top to bottom: every node whose ancestors are all open. */
/** How long a row stays lit after its object changed, by how much is made of the change. In step with effects.ts. */
const LIT_MS = { clear: 1300, quiet: 900 };
/** Removing a hundred objects should not fill the tree with rows on their way out. */
const MOST_LEAVING = 12;

/** A row for an object that was just removed, shown for a moment where it used to be. */
interface LeavingRow {
  node: SceneNode;
  depth: number;
  /** The row it is drawn above, or `null` for the end of the list. */
  before: string | null;
}

/** The lock on a row the agent holds. A bar of light crosses it, and it alone: the name is left as it is. */
function AgentLock() {
  return (
    <span className="agent-lock" role="img" aria-label="Locked while the agent works" title="Locked while the agent works">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2M4.5 7h7A1.5 1.5 0 0 1 13 8.5v4a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 12.5v-4A1.5 1.5 0 0 1 4.5 7z" />
      </svg>
      <i />
    </span>
  );
}

/** The rows to light up for a change: each touched node, or the closed node it is folded away in. */
function litRows(touch: Touch, scene: Scene, rows: readonly TreeRow[]): Set<string> {
  const visible = new Set(rows.map((row) => row.node.id));
  const lit = new Set<string>();
  for (const touched of touch.ids) {
    for (let id: string | null = touched; id !== null; id = findNode(scene, id)?.parent ?? null) {
      if (!visible.has(id)) continue;
      lit.add(id);
      break;
    }
  }
  return lit;
}

function leavingRows(touch: Touch, scene: Scene, collapsed: ReadonlySet<string>): LeavingRow[] {
  if (touch.removed.length === 0) return [];
  const before = rowsOf(touch.before, collapsed);
  return touch.removed.slice(0, MOST_LEAVING).flatMap((node) => {
    const at = before.findIndex((row) => row.node.id === node.id);
    if (at === -1) return [];
    const next = before.slice(at + 1).find((row) => findNode(scene, row.node.id));
    return [{ node, depth: before[at]!.depth, before: next?.node.id ?? null }];
  });
}

function rowsOf(scene: Scene, collapsed: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (ids: readonly string[], depth: number, parentHidden: boolean) => {
    for (const id of ids) {
      const node = findNode(scene, id);
      if (!node) continue;
      const open = node.children.length > 0 && !collapsed.has(id);
      const hidden = parentHidden || !node.visible;
      rows.push({ node, depth, open, hidden });
      if (open) walk(node.children, depth + 1, hidden);
    }
  };
  walk(scene.roots, 0, false);
  return rows;
}

export function SceneTree() {
  const editor = useEditor();
  const scene = useEditorState((state) => state.scene);
  const selection = useEditorState((state) => state.selection);
  // What the agent holds in the turn that is running, and what it is still writing.
  const locks = useEditorState((state) => state.locks);
  const preview = useEditorState((state) => state.preview);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; node: string | null } | null>(null);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const list = useRef<HTMLDivElement>(null);
  /** Where a Shift-click range starts from. */
  const anchor = useRef<string | null>(null);

  /** The change being shown in the tree right now: lit rows, and rows on their way out. */
  const [shown, setShown] = useState<Touch | null>(null);

  const rows = rowsOf(scene, collapsed);
  const selected = new Set(selection);
  const lit = shown ? litRows(shown, scene, rows) : undefined;
  const leaving = shown ? leavingRows(shown, scene, collapsed) : [];
  // Two names for the same animation: going from one to the other is what starts it again.
  const turn = shown && shown.stamp % 2 === 0 ? "a" : "b";
  const leavingRow = (row: LeavingRow) => (
    <div key={`leaving-${row.node.id}`} aria-hidden="true" style={{ marginLeft: row.depth * INDENT }} className="row-leave pointer-events-none mb-[3px] flex min-h-[30px] items-center gap-1.5 rounded-lg py-[3px] pr-1 pl-1 text-[13.5px]/[1.2] font-semibold text-dim line-through">
      <span className="w-3.5 shrink-0" />
      <span className="flex shrink-0 opacity-50">
        <NodeThumb node={row.node} width={20} height={18} />
      </span>
      <span className="min-w-0 flex-1 truncate">{row.node.name}</span>
    </div>
  );

  // A change by the agent, an undo, or something added or removed shows in the tree as well as
  // in the view, so it is seen even when the object is off screen. Only changes made while the
  // tree is open are shown: opening the panel does not replay the last one.
  useEffect(() => {
    let last = editor.getState().touch;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = editor.subscribe(() => {
      const { touch } = editor.getState();
      if (touch === last) return;
      last = touch;
      if (!touch || (touch.style !== "clear" && touch.style !== "quiet")) return;
      clearTimeout(timer);
      setShown(touch);
      timer = setTimeout(() => setShown(null), LIT_MS[touch.style]);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [editor]);

  // Selecting something in the viewport that sits inside a closed node opens the way to it.
  useEffect(() => {
    let last = editor.getState().selection;
    return editor.subscribe(() => {
      const state = editor.getState();
      if (state.selection === last) return;
      last = state.selection;
      const newest = state.selection.at(-1);
      if (newest === undefined) return;
      const above: string[] = [];
      for (let id = findNode(state.scene, newest)?.parent ?? null; id !== null; id = findNode(state.scene, id)?.parent ?? null) above.push(id);
      setCollapsed((current) => (above.some((id) => current.has(id)) ? new Set([...current].filter((id) => !above.includes(id))) : current));
    });
  }, [editor]);

  useEffect(() => {
    const newest = selection.at(-1);
    if (newest !== undefined) list.current?.querySelector(`[data-node="${newest}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selection]);

  // ---------------------------------------------------------------------------
  // Selecting
  // ---------------------------------------------------------------------------

  const selectOnly = (id: string) => {
    anchor.current = id;
    editor.select([id]);
  };

  /** Selects every row from the anchor to this one. This one ends up last, as the newest. */
  const selectTo = (id: string) => {
    const from = rows.findIndex((row) => row.node.id === anchor.current);
    const to = rows.findIndex((row) => row.node.id === id);
    if (from === -1 || to === -1) return selectOnly(id);
    const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((row) => row.node.id);
    editor.select(from > to ? range.reverse() : range);
  };

  const onRowClick = (event: MouseEvent, id: string) => {
    if (event.shiftKey) {
      selectTo(id);
    } else if (event.metaKey || event.ctrlKey) {
      anchor.current = id;
      editor.pick(id, true);
    } else {
      selectOnly(id);
    }
  };

  const toggle = (node: SceneNode) => {
    const closing = !collapsed.has(node.id);
    setCollapsed((current) => {
      const next = new Set(current);
      if (closing) next.add(node.id);
      else next.delete(node.id);
      return next;
    });
    // A selection must stay in sight. If closing a node would fold it away, select the node instead.
    if (closing && selection.some((id) => id !== node.id && isSelfOrAncestor(scene, node.id, id))) selectOnly(node.id);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
    const newest = selection.at(-1);
    const index = rows.findIndex((row) => row.node.id === newest);
    const row = rows[index];
    const go = (to: number) => {
      const target = rows[to]?.node.id;
      if (target === undefined) return;
      if (event.shiftKey) selectTo(target);
      else selectOnly(target);
    };

    if (event.key === "ArrowDown") go(index + 1);
    else if (event.key === "ArrowUp") go(index === -1 ? rows.length - 1 : index - 1);
    else if (event.key === "ArrowRight" && row) {
      if (row.open) go(index + 1);
      else if (row.node.children.length > 0) toggle(row.node);
    } else if (event.key === "ArrowLeft" && row) {
      if (row.open) toggle(row.node);
      else if (row.node.parent !== null) selectOnly(row.node.parent);
    } else if ((event.key === "Enter" || event.key === "F2") && row) setRenaming(row.node.id);
    else return;
    event.preventDefault();
  };

  // ---------------------------------------------------------------------------
  // Dragging
  // ---------------------------------------------------------------------------

  /** Where the dragged nodes would go if dropped on this row at this height. `null` if they cannot go there. */
  const targetOn = (row: TreeRow, event: DragEvent): DropTarget | null => {
    const box = event.currentTarget.getBoundingClientRect();
    const height = (event.clientY - box.top) / box.height;
    const zone = height < 0.25 ? "before" : height > 0.75 ? "after" : "inside";
    const moving = topLevelOnly(scene, selection);
    const { node } = row;

    let parent: string | null;
    let before: string | null = null;
    if (zone === "inside") {
      parent = node.id;
    } else {
      // Just under an open node is the place of its first child.
      const intoNode = zone === "after" && row.open;
      parent = intoNode ? node.id : node.parent;
      const siblings = childrenOf(scene, parent);
      const from = intoNode ? 0 : siblings.indexOf(node.id) + (zone === "after" ? 1 : 0);
      before = siblings.slice(from).find((id) => !moving.includes(id)) ?? null;
    }
    const target = parent;
    if (target !== null && moving.some((id) => isSelfOrAncestor(scene, id, target))) return null;
    return { parent, before, row: node.id, zone };
  };

  const offer = (event: DragEvent, target: DropTarget | null) => {
    if (!event.dataTransfer.types.includes(NODE_DRAG)) return;
    event.stopPropagation();
    if (target) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    }
    setDrop((current) => (current && target && current.parent === target.parent && current.before === target.before && current.row === target.row && current.zone === target.zone ? current : target));
  };

  const accept = (event: DragEvent, target: DropTarget | null) => {
    if (!event.dataTransfer.types.includes(NODE_DRAG)) return;
    event.preventDefault();
    event.stopPropagation();
    setDrop(null);
    if (!target) return;
    editor.moveNodes(selection, target.parent, target.before);
    const opened = target.parent;
    if (opened !== null) setCollapsed((current) => (current.has(opened) ? new Set([...current].filter((id) => id !== opened)) : current));
  };

  const END: DropTarget = { parent: null, before: null, row: null, zone: "after" };

  // ---------------------------------------------------------------------------
  // Menus
  // ---------------------------------------------------------------------------

  const menuEntries = (): MenuEntry[] => {
    const id = menu?.node;
    if (id == null) return addEntries(editor);
    const many = selection.length > 1;
    return [
      { label: "Rename", keys: "↵", disabled: many, onSelect: () => setRenaming(id) },
      { label: "Duplicate", keys: `${MOD}D`, onSelect: () => editor.duplicateSelection() },
      { label: "Frame in view", keys: "F", onSelect: () => editor.focusSelection() },
      "separator",
      { label: many ? `Delete ${selection.length} objects` : "Delete", keys: DELETE, danger: true, onSelect: () => editor.deleteSelection() },
    ];
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader title={WORDS.panels.scene} />
      <div
        ref={list}
        role="tree"
        aria-label="Scene"
        aria-multiselectable="true"
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-6 outline-none"
        style={shown && shown.style !== "clear" ? { "--lit": `${LIT_MS.quiet}ms` } as CSSProperties : undefined}
        onKeyDown={onKeyDown}
        onClick={(event) => {
          if (event.target === event.currentTarget) editor.select([]);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY, node: null });
        }}
        onDragOver={(event) => offer(event, END)}
        onDrop={(event) => accept(event, END)}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop(null);
        }}
      >
        {rows.map((row) => {
          const { node, depth } = row;
          const isSelected = selected.has(node.id);
          const mark = drop?.row === node.id ? drop.zone : undefined;
          // A row that is new slides open as well as lighting up.
          // A node that was on screen as a preview is already known: it neither slides open nor lights up.
          const landed = shown?.landed.includes(node.id) ?? false;
          const isNew = shown !== null && shown.ids.includes(node.id) && !findNode(shown.before, node.id);
          const flash = lit?.has(node.id) && !landed ? `row-${isNew ? "new" : "lit"}-${turn}` : "";
          return (
            <Fragment key={node.id}>
            {leaving.filter((row) => row.before === node.id).map(leavingRow)}
            <div
              role="treeitem"
              aria-selected={isSelected}
              aria-level={depth + 1}
              aria-expanded={node.children.length > 0 ? row.open : undefined}
              data-node={node.id}
              draggable={renaming !== node.id && !locks.has(node.id)}
              style={{ marginLeft: depth * INDENT }}
              className={`group relative mb-[3px] flex min-h-[30px] items-center gap-1.5 rounded-lg py-[3px] pr-1 pl-1 text-[13.5px]/[1.2] font-semibold ${
                isSelected ? "bg-accent-soft text-accent-text" : "hover:bg-inset"
              } ${mark === "inside" ? "ring-1 ring-accent ring-inset" : ""} ${flash}`}
              onClick={(event) => onRowClick(event, node.id)}
              onDoubleClick={() => setRenaming(node.id)}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (!isSelected) selectOnly(node.id);
                setMenu({ x: event.clientX, y: event.clientY, node: node.id });
              }}
              onDragStart={(event) => {
                if (!isSelected) selectOnly(node.id);
                event.dataTransfer.setData(NODE_DRAG, node.id);
                event.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => setDrop(null)}
              onDragOver={(event) => offer(event, targetOn(row, event))}
              onDrop={(event) => accept(event, targetOn(row, event))}
            >
              {node.children.length > 0 ? (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={row.open ? "Collapse" : "Expand"}
                  className="flex h-5 w-3.5 shrink-0 items-center justify-center text-dim hover:text-ink"
                  onClick={(event) => {
                    event.stopPropagation();
                    toggle(node);
                  }}
                  onDoubleClick={(event) => event.stopPropagation()}
                >
                  <span className={`flex transition-transform duration-100 ${row.open ? "rotate-90" : ""}`}>
                    <ChevronRight size={14} />
                  </span>
                </button>
              ) : (
                <span className="w-3.5 shrink-0" />
              )}
              <span className={`flex shrink-0 ${row.hidden ? "opacity-50" : ""}`}>
                <NodeThumb node={node} width={20} height={18} />
              </span>
              {renaming === node.id ? (
                <TextField
                  label="Name"
                  value={node.name}
                  autoFocus
                  className="h-6 min-w-0 flex-1 rounded-md bg-bg px-1.5 text-ink ring-1 ring-accent"
                  onCommit={(name) => editor.rename(node.id, name)}
                  onDone={() => {
                    setRenaming(null);
                    list.current?.focus();
                  }}
                />
              ) : (
                <span className={`min-w-0 flex-1 truncate ${row.hidden ? "opacity-50" : ""}`}>{node.name}</span>
              )}
              {locks.has(node.id) && <AgentLock />}
              <button
                type="button"
                tabIndex={-1}
                aria-label={node.visible ? "Hide" : "Show"}
                className={`flex size-6 shrink-0 items-center justify-center rounded-md text-dim hover:text-ink ${node.visible ? "opacity-0 group-hover:opacity-100" : ""}`}
                onClick={(event) => {
                  event.stopPropagation();
                  editor.setVisible(isSelected ? selection : [node.id], !node.visible);
                }}
                onDoubleClick={(event) => event.stopPropagation()}
              >
                {node.visible ? <EyeIcon size={14} /> : <EyeOffIcon size={14} />}
              </button>
              {(mark === "before" || mark === "after") && (
                <span
                  className={`pointer-events-none absolute right-1 z-10 h-0.5 rounded bg-accent ${mark === "before" ? "-top-px" : "-bottom-px"}`}
                  style={{ left: 6 + (mark === "after" && row.open ? INDENT : 0) }}
                />
              )}
            </div>
            </Fragment>
          );
        })}
        {leaving.filter((row) => row.before === null).map(leavingRow)}
        {preview?.tops.map((id) => {
          // What the agent is writing right now. It is not in the scene yet, so it cannot be selected or edited.
          const node = findNode(preview.scene, id);
          return (
            node && (
              <div key={`preview-${id}`} className="row-arrive mb-[3px] flex min-h-[30px] items-center gap-1.5 rounded-lg py-[3px] pr-1 pl-1 text-[13.5px]/[1.2] font-semibold">
                <span className="w-3.5 shrink-0" />
                <span className="flex shrink-0">
                  <NodeThumb node={node} width={20} height={18} />
                </span>
                <span className="min-w-0 flex-1 truncate">{node.name}</span>
                <AgentLock />
                <span className="size-6 shrink-0" />
              </div>
            )
          );
        })}
        {drop?.row === null && <div className="pointer-events-none mx-2 h-0.5 rounded bg-accent" />}
        {rows.length === 0 && <p className="px-2 py-1 text-dim">Nothing here yet. Add something from the shelf under the view.</p>}
      </div>
      {menu && <Menu at={menu} entries={menuEntries()} onClose={() => setMenu(null)} />}
    </div>
  );
}
