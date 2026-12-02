// A pop-up menu: the scene menu in the top bar and the right-click menu in the scene list.

import { useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type MenuEntry =
  | "separator"
  | { label: string; icon?: ReactNode; keys?: string; danger?: boolean; disabled?: boolean; onSelect: () => void };

const ROW = 30;
const WIDTH = 200;

/** A menu at a point on the screen. It closes itself on a choice, a click elsewhere, or Escape. */
export function Menu({ at, entries, onClose }: { at: { x: number; y: number }; entries: readonly MenuEntry[]; onClose: () => void }) {
  // Kept on screen: a menu opened near the bottom or right edge moves up or left.
  const height = entries.reduce((sum, entry) => sum + (entry === "separator" ? 9 : ROW), 10);
  const left = Math.max(4, Math.min(at.x, window.innerWidth - WIDTH - 4));
  const top = Math.max(4, Math.min(at.y, window.innerHeight - height - 4));
  const first = entries.findIndex((entry) => entry !== "separator" && !entry.disabled);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? current + 1 : current - 1;
    items[(next + items.length) % items.length]?.focus();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50"
      onPointerDown={onClose}
      onContextMenu={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div
        role="menu"
        className="absolute rounded-[10px] border border-line bg-panel p-1 shadow-lift"
        style={{ left, top, width: WIDTH }}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        {entries.map((entry, index) =>
          entry === "separator" ? (
            <div key={index} className="mx-1 my-1 h-px bg-line" />
          ) : (
            <button
              key={index}
              type="button"
              role="menuitem"
              autoFocus={index === first}
              disabled={entry.disabled}
              onClick={() => {
                onClose();
                entry.onSelect();
              }}
              style={{ height: ROW }}
              className={`flex w-full items-center gap-2 rounded-md px-2 text-left font-semibold outline-none enabled:hover:bg-inset enabled:focus-visible:bg-inset disabled:opacity-40 ${
                entry.danger ? "text-danger" : "text-ink"
              }`}
            >
              {entry.icon && <span className={`flex w-[18px] shrink-0 justify-center ${entry.danger ? "" : "text-dim"}`}>{entry.icon}</span>}
              <span className="flex-1 truncate">{entry.label}</span>
              {entry.keys && <span className="font-mono text-[11px] text-dim">{entry.keys}</span>}
            </button>
          ),
        )}
      </div>
    </div>,
    document.body,
  );
}

/** A button that opens a menu just beneath itself. */
export function MenuButton({ label, entries, className, children }: { label: string; entries: readonly MenuEntry[]; className: string; children: ReactNode }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        className={className}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setAt({ x: box.left, y: box.bottom + 4 });
        }}
      >
        {children}
      </button>
      {at && <Menu at={at} entries={entries} onClose={() => setAt(null)} />}
    </>
  );
}
