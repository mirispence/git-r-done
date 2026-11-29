import { useEffect } from "react";

/**
 * A keyboard shortcut. Pressing it clicks (or focuses) the control marked
 * `data-shortcut={id}`, so it does exactly what the control does, asks the
 * same confirmations, and does nothing while that control is disabled,
 * hidden or behind the Commit dialog.
 */
export type Shortcut = {
  id: ShortcutId;
  /** What it does, for the shortcut list in Settings. */
  label: string;
  /** How it is shown in hints, e.g. "Ctrl+P". */
  keys: string;
  /** The `aria-keyshortcuts` value. */
  aria: string;
  /** "focus" moves focus to the control instead of clicking it. */
  does: "click" | "focus";
  matches: (e: KeyboardEvent) => boolean;
};

export type ShortcutId = "fetch" | "pull" | "push" | "commit" | "refresh" | "switchBranch" | "filter";

/** Ctrl plus `key`, with Shift exactly when `shift`. */
const ctrl = (key: string, shift = false) => (e: KeyboardEvent) =>
  e.ctrlKey && !e.altKey && !e.metaKey && e.shiftKey === shift && e.key.toLowerCase() === key;

const noModifiers = (e: KeyboardEvent) => !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;

export const SHORTCUTS: Shortcut[] = [
  { id: "pull", label: "Pull", keys: "Ctrl+P", aria: "Control+P", does: "click", matches: ctrl("p") },
  { id: "push", label: "Push (asks first)", keys: "Ctrl+Shift+P", aria: "Control+Shift+P", does: "click", matches: ctrl("p", true) },
  { id: "fetch", label: "Fetch", keys: "Ctrl+Shift+F", aria: "Control+Shift+F", does: "click", matches: ctrl("f", true) },
  { id: "commit", label: "Commit…", keys: "Ctrl+K", aria: "Control+K", does: "click", matches: ctrl("k") },
  {
    id: "refresh",
    label: "Refresh status",
    keys: "F5",
    aria: "F5 Control+R",
    does: "click",
    matches: (e) => (e.key === "F5" && noModifiers(e)) || ctrl("r")(e),
  },
  { id: "switchBranch", label: "Pick a branch to switch to", keys: "Ctrl+B", aria: "Control+B", does: "focus", matches: ctrl("b") },
  { id: "filter", label: "Filter Repos", keys: "Ctrl+F", aria: "Control+F", does: "focus", matches: ctrl("f") },
];

const byId = Object.fromEntries(SHORTCUTS.map((s) => [s.id, s])) as Record<ShortcutId, Shortcut>;

/** `label` with its shortcut, for a tooltip: "Pull (Ctrl+P)". */
export function withShortcut(label: string, id: ShortcutId): string {
  return `${label} (${byId[id].keys})`;
}

/** The attributes that tie a control to its shortcut and announce it. */
export function shortcutProps(id: ShortcutId) {
  return { "data-shortcut": id, "aria-keyshortcuts": byId[id].aria };
}

/** Input types that take no typed text, so shortcuts still work while one has focus. */
const NOT_TEXT = ["button", "checkbox", "color", "file", "radio", "range", "reset", "submit"];

/** Whether keys pressed in `target` are typing into a text field. Dropdowns and checkboxes aren't. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && !NOT_TEXT.includes(target.type);
}

/** Whether `el` can be used now: not disabled and not behind an inert part of the page. */
function usable(el: HTMLElement): boolean {
  return !(el as HTMLButtonElement).disabled && !el.closest("[inert]");
}

/**
 * Handles one key press: runs its shortcut, unless the user is typing in a
 * text field. A matched press never reaches the webview's own handling
 * (Ctrl+P printing, F5 reloading), even when it does nothing.
 */
export function handleShortcut(e: KeyboardEvent, root: ParentNode = document) {
  const shortcut = SHORTCUTS.find((s) => s.matches(e));
  if (!shortcut) return;
  e.preventDefault();
  if (e.repeat || typing(e.target)) return;
  const el = root.querySelector<HTMLElement>(`[data-shortcut="${shortcut.id}"]`);
  if (!el || !usable(el)) return;
  if (shortcut.does === "focus") el.focus();
  else el.click();
}

/** Listens for the keyboard shortcuts while mounted. */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => handleShortcut(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
