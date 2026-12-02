// The form controls of the inspector: text, numbers that can be dragged, colors, choices
// and switches. Each shows a value from the scene and reports edits; none keeps the value
// itself, so undo, redo and the agent's edits show up in them at once.

import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ChevronDown } from "./icons";

/** The label at the start of a row in the inspector. */
export const LABEL = "w-[68px] shrink-0 truncate text-dim";
const FIELD = "flex h-6 min-w-0 flex-1 items-center rounded bg-raised ring-1 ring-transparent transition-shadow hover:bg-hover focus-within:bg-raised focus-within:ring-accent/60";

/** A line of text. The edit is reported once, on Enter or when the field is left; Escape abandons it. */
export function TextField({
  value,
  label,
  className = "",
  autoFocus = false,
  onCommit,
  onDone,
}: {
  value: string;
  label: string;
  className?: string;
  autoFocus?: boolean;
  onCommit: (value: string) => void;
  /** Called when editing ends, however it ends. */
  onDone?: () => void;
}) {
  // What is being typed. `null` while the field is not being edited, when it shows `value`.
  const [draft, setDraft] = useState<string | null>(null);
  const abandoned = useRef(false);
  return (
    <input
      aria-label={label}
      className={className}
      value={draft ?? value}
      autoFocus={autoFocus}
      spellCheck={false}
      autoComplete="off"
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if (!abandoned.current && draft !== null && draft !== value) onCommit(draft);
        abandoned.current = false;
        setDraft(null);
        onDone?.();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          abandoned.current = true;
          event.currentTarget.blur();
        }
      }}
    />
  );
}

export interface NumberOptions {
  value: number;
  /** How much one pixel of dragging, or one press of an arrow key, changes the value. */
  step?: number;
  min?: number;
  max?: number;
  onChange: (value: number) => void;
  /** Around a run of changes that should be one undo step: a drag, or a held arrow key. */
  onBegin?: () => void;
  onEnd?: () => void;
}

function fit(value: number, { min = -Infinity, max = Infinity }: NumberOptions): number {
  const rounded = Math.round(Math.min(max, Math.max(min, value)) * 1e4) / 1e4;
  return rounded === 0 ? 0 : rounded;
}

/** Where the value lies between `min` and `max`, from 0 to 1. */
function portion({ value, min = 0, max = 1 }: NumberOptions): number {
  return max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
}

/** Hold Shift for coarse changes and Alt for fine ones. */
function pace(event: { shiftKey: boolean; altKey: boolean }): number {
  return event.shiftKey ? 10 : event.altKey ? 0.1 : 1;
}

/**
 * Pointer handlers that turn dragging sideways on an element into changes of a number.
 * A press and release without dragging calls `onClick` instead.
 */
export function useScrub(options: NumberOptions, onClick?: () => void) {
  const drag = useRef<{ x: number; value: number; moved: boolean } | null>(null);
  const finish = () => {
    const ended = drag.current;
    drag.current = null;
    if (!ended) return;
    if (ended.moved) options.onEnd?.();
    else onClick?.();
  };
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { x: event.clientX, value: options.value, moved: false };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const current = drag.current;
      if (!current) return;
      const distance = Math.round(event.clientX - current.x);
      if (!current.moved) {
        if (Math.abs(distance) < 3) return;
        current.moved = true;
        options.onBegin?.();
      }
      options.onChange(fit(current.value + distance * (options.step ?? 0.1) * pace(event), options));
    },
    onPointerUp: finish,
    onPointerCancel: finish,
  };
}

/**
 * A number. Type a value, press the up and down arrows, or drag the letter in front of it.
 * `prefix` is that letter (X, Y, Z); without one the field is only for typing, and a
 * `ScrubLabel` beside it does the dragging.
 */
export function NumberField({
  label,
  prefix,
  prefixClass = "text-dim",
  bar = false,
  ...options
}: NumberOptions & { label: string; prefix?: ReactNode; prefixClass?: string; /** Shade the field in proportion to the value between `min` and `max`. */ bar?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const abandoned = useRef(false);
  const stepping = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const scrub = useScrub(options, () => input.current?.focus());

  const commit = () => {
    if (draft === null) return;
    const typed = Number(draft.trim().replace(",", "."));
    if (draft.trim() !== "" && Number.isFinite(typed) && fit(typed, options) !== options.value) options.onChange(fit(typed, options));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      abandoned.current = true;
      event.currentTarget.blur();
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      if (!stepping.current) {
        stepping.current = true;
        options.onBegin?.();
      }
      const direction = event.key === "ArrowUp" ? 1 : -1;
      setDraft(null);
      options.onChange(fit(options.value + direction * (options.step ?? 0.1) * pace(event), options));
    }
  };

  const stopStepping = () => {
    if (!stepping.current) return;
    stepping.current = false;
    options.onEnd?.();
  };

  return (
    <div className={`${FIELD} relative overflow-hidden`}>
      {bar && <span className="pointer-events-none absolute inset-y-0 left-0 bg-text/10" style={{ width: `${portion(options) * 100}%` }} />}
      {prefix !== undefined && (
        <span {...scrub} className={`relative w-[18px] shrink-0 cursor-ew-resize touch-none text-center text-[11px] ${prefixClass}`}>
          {prefix}
        </span>
      )}
      <input
        ref={input}
        aria-label={label}
        inputMode="decimal"
        spellCheck={false}
        autoComplete="off"
        className={`relative w-full min-w-0 bg-transparent pr-1.5 tabular-nums ${prefix === undefined ? "pl-2" : ""}`}
        value={draft ?? format(options.value)}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onKeyUp={stopStepping}
        onBlur={() => {
          stopStepping();
          if (!abandoned.current) commit();
          abandoned.current = false;
          setDraft(null);
        }}
      />
    </div>
  );
}

/** A row's label that changes the row's number when dragged sideways. */
export function ScrubLabel({ children, ...options }: NumberOptions & { children: ReactNode }) {
  const scrub = useScrub(options);
  return (
    <span {...scrub} className={`${LABEL} cursor-ew-resize touch-none`}>
      {children}
    </span>
  );
}

/** Three decimal places at most, and no trailing zeros: 1.5, not 1.5000. */
function format(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/** A color: a swatch that opens the system's color picker, and its hex code to type or paste. */
export function ColorField({ value, label, onChange, onBegin, onEnd }: { value: string; label: string; onChange: (value: string) => void; onBegin?: () => void; onEnd?: () => void }) {
  // Dragging inside the color picker reports a change for every movement; together they are one undo step.
  const picking = useRef(false);
  const stopPicking = () => {
    if (!picking.current) return;
    picking.current = false;
    onEnd?.();
  };
  return (
    <div className={`${FIELD} gap-2 pl-1`}>
      <span className="relative h-4 w-7 shrink-0 overflow-hidden rounded-[3px] ring-1 ring-white/15" style={{ background: value }}>
        <input
          type="color"
          aria-label={label}
          // The browser's own "change" event, which React does not pass on, says the picker was closed.
          ref={(element) => {
            element?.addEventListener("change", stopPicking);
            return () => element?.removeEventListener("change", stopPicking);
          }}
          value={value}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
          onPointerDown={stopPicking}
          onBlur={stopPicking}
          onChange={(event) => {
            if (!picking.current) {
              picking.current = true;
              onBegin?.();
            }
            onChange(event.target.value.toLowerCase());
          }}
        />
      </span>
      <TextField
        label={`${label} hex code`}
        value={value.toUpperCase()}
        className="w-full min-w-0 bg-transparent pr-1.5 tabular-nums"
        onCommit={(text) => {
          const color = parseColor(text);
          if (color && color !== value.toLowerCase()) onChange(color);
        }}
      />
    </div>
  );
}

/** Reads "#f80", "f80", "#FF8800" or "ff8800" as "#ff8800". Undefined for anything else. */
export function parseColor(text: string): string | undefined {
  const hex = text.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{6}$/.test(hex)) return `#${hex}`;
  if (/^[0-9a-f]{3}$/.test(hex)) return `#${[...hex].map((digit) => digit + digit).join("")}`;
  return undefined;
}

export function SelectField<T extends string>({ value, label, options, onChange }: { value: T; label: string; options: readonly { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <div className="relative min-w-0 flex-1">
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
        className="h-6 w-full appearance-none rounded bg-raised pr-6 pl-2 ring-1 ring-transparent hover:bg-hover focus-visible:ring-accent/60"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <span className="pointer-events-none absolute top-1.5 right-1.5 text-dim">
        <ChevronDown size={12} />
      </span>
    </div>
  );
}

export function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${on ? "bg-accent" : "bg-hover"}`}
    >
      <span className={`absolute top-0.5 left-0.5 size-3 rounded-full bg-text transition-transform ${on ? "translate-x-3" : ""}`} />
    </button>
  );
}
