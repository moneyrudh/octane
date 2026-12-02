// Buttons with a tooltip that names what they do and the key that does the same.

import type { ReactNode } from "react";

/** Shows a small label under its child after the pointer has rested on it for a moment. */
export function Tip({ text, keys, align = "center", children }: { text: string; keys?: string; align?: "start" | "center" | "end"; children: ReactNode }) {
  const side = align === "start" ? "left-0" : align === "end" ? "right-0" : "left-1/2 -translate-x-1/2";
  return (
    <span className="group/tip relative flex">
      {children}
      <span
        role="tooltip"
        className={`pointer-events-none absolute top-full z-40 mt-1.5 rounded bg-raised px-1.5 py-1 text-[11px] whitespace-nowrap text-text opacity-0 shadow-lg ring-1 ring-line transition-opacity group-hover/tip:opacity-100 group-hover/tip:delay-500 ${side}`}
      >
        {text}
        {keys && <span className="ml-2 text-faint">{keys}</span>}
      </span>
    </span>
  );
}

export function IconButton({
  label,
  keys,
  active = false,
  disabled = false,
  align,
  onClick,
  children,
}: {
  label: string;
  keys?: string;
  active?: boolean;
  disabled?: boolean;
  align?: "start" | "center" | "end";
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tip text={label} keys={keys} align={align}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onClick={onClick}
        className={`flex size-7 items-center justify-center rounded transition-colors disabled:opacity-30 ${
          active ? "bg-accent/15 text-accent" : "text-dim enabled:hover:bg-hover enabled:hover:text-text"
        }`}
      >
        {children}
      </button>
    </Tip>
  );
}
