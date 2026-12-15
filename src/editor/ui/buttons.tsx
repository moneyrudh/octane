// Buttons: plain ones, ones that show only an icon and name it in a tooltip, and rows of
// them where one is chosen at a time.

import type { ReactNode } from "react";

/**
 * A button with an outline. One that is switched on (`aria-pressed`) takes the accent color.
 * `BUTTON_BASE` leaves the corner radius and the padding to whoever uses it.
 */
export const BUTTON_BASE =
  "inline-flex shrink-0 items-center justify-center gap-1.5 border border-line bg-panel text-[13px]/none font-semibold text-ink transition-colors enabled:hover:bg-inset disabled:opacity-40 aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-accent-text aria-pressed:enabled:hover:bg-accent-soft";
export const BUTTON = `${BUTTON_BASE} rounded-[9px]`;
/** The one button on a panel that carries out what the panel is for. */
export const BUTTON_MAIN =
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[9px] border border-accent bg-accent px-3.5 py-[7px] text-[13px]/none font-bold text-on-accent transition-opacity enabled:hover:opacity-90 disabled:opacity-40";

/**
 * The frame around a row of choices, and one choice in it. The chosen one (`aria-pressed`,
 * which every choice must set to true or false) is filled in. `SEGMENT_BASE` leaves the
 * layout inside a choice, and the size of its text, to whoever uses it.
 */
export const SEGMENTS = "gap-0.5 rounded-[11px] border border-line bg-panel p-[3px]";
export const SEGMENT_BASE = "inline-flex min-w-0 items-center justify-center rounded-lg font-semibold text-ink transition-colors aria-[pressed=false]:hover:bg-inset aria-pressed:bg-ink aria-pressed:text-panel";
export const SEGMENT = `${SEGMENT_BASE} gap-1.5 text-[13px]/none`;

/** The small heading over a part of a panel. */
export const HEADING = "text-[12px]/none font-bold text-dim";

/** Shows a small label beside its child after the pointer has rested on it for a moment. */
export function Tip({
  text,
  keys,
  align = "center",
  above = false,
  children,
}: {
  text: string;
  keys?: string;
  align?: "start" | "center" | "end";
  /** Show the label over the child, for controls near the bottom of what holds them. */
  above?: boolean;
  children: ReactNode;
}) {
  const side = align === "start" ? "left-0" : align === "end" ? "right-0" : "left-1/2 -translate-x-1/2";
  return (
    <span className="group/tip relative flex">
      {children}
      <span
        role="tooltip"
        className={`pointer-events-none absolute z-40 rounded-md border border-line bg-inset px-2 py-1.5 text-[12px]/none font-semibold whitespace-nowrap text-ink opacity-0 shadow-lift transition-opacity group-hover/tip:opacity-100 group-hover/tip:delay-500 ${
          above ? "bottom-full mb-1.5" : "top-full mt-1.5"
        } ${side}`}
      >
        {text}
        {keys && <Key className="ml-2">{keys}</Key>}
      </span>
    </span>
  );
}

/** The key that does the same as a button, drawn as a key cap. */
export function Key({ className = "", children }: { className?: string; children: ReactNode }) {
  return <kbd className={`rounded border border-current px-1 py-0.5 font-mono text-[10.5px]/none font-medium opacity-55 ${className}`}>{children}</kbd>;
}

export function IconButton({
  label,
  keys,
  active,
  disabled = false,
  align,
  above,
  onClick,
  children,
}: {
  label: string;
  keys?: string;
  /** For a button that switches something on and off. Leave out for one that just does something. */
  active?: boolean;
  disabled?: boolean;
  align?: "start" | "center" | "end";
  above?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tip text={label} keys={keys} align={align} above={above}>
      <button type="button" aria-label={label} aria-pressed={active} disabled={disabled} onClick={onClick} className={`${BUTTON} p-[7px]`}>
        {children}
      </button>
    </Tip>
  );
}
