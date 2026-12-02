// How shortcut keys are written in tooltips and menus: the symbols a Mac user expects on a
// Mac, and words everywhere else.

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export const MOD = MAC ? "⌘" : "Ctrl+";
export const SHIFT = MAC ? "⇧" : "Shift+";
export const DELETE = MAC ? "⌫" : "Del";

/** True if key presses are going into a text box, so they must not be taken as shortcuts. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  // A color swatch or a checkbox keeps the focus after a click, but nobody types into one.
  if (target instanceof HTMLInputElement) return !NOT_TEXT.has(target.type);
  return target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

const NOT_TEXT = new Set(["color", "checkbox", "radio", "range", "button", "file"]);
