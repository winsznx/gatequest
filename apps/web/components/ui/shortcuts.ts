/**
 * Keyboard shortcut naming shared by Kbd, Tooltip and IconButton. Shortcuts are
 * written with "Mod" for the platform command key: ["Shift", "Mod", "Z"].
 */

export type Platform = "mac" | "other";

export interface KeyName {
  /** What the key cap shows. */
  glyph: string;
  /** What a screen reader says for the glyph. */
  spoken: string;
}

const MAC_KEYS: Record<string, KeyName> = {
  Mod: { glyph: "⌘", spoken: "Command" },
  Shift: { glyph: "⇧", spoken: "Shift" },
  Alt: { glyph: "⌥", spoken: "Option" },
  Control: { glyph: "⌃", spoken: "Control" },
};

const OTHER_KEYS: Record<string, KeyName> = {
  Mod: { glyph: "Ctrl", spoken: "Control" },
  Control: { glyph: "Ctrl", spoken: "Control" },
  Shift: { glyph: "Shift", spoken: "Shift" },
  Alt: { glyph: "Alt", spoken: "Alt" },
};

const SHARED_KEYS: Record<string, KeyName> = {
  Escape: { glyph: "Esc", spoken: "Escape" },
  Enter: { glyph: "Enter", spoken: "Enter" },
  Delete: { glyph: "Delete", spoken: "Delete" },
  Backspace: { glyph: "Backspace", spoken: "Backspace" },
  Tab: { glyph: "Tab", spoken: "Tab" },
  " ": { glyph: "Space", spoken: "Space" },
  Space: { glyph: "Space", spoken: "Space" },
  ArrowUp: { glyph: "↑", spoken: "Up arrow" },
  ArrowDown: { glyph: "↓", spoken: "Down arrow" },
  ArrowLeft: { glyph: "←", spoken: "Left arrow" },
  ArrowRight: { glyph: "→", spoken: "Right arrow" },
  "+": { glyph: "+", spoken: "Plus" },
  "-": { glyph: "−", spoken: "Minus" },
};

/** aria-keyshortcuts spells a few keys by name because "+" is its separator. */
const ARIA_KEYS: Record<string, string> = {
  " ": "Space",
  Space: "Space",
  "+": "Plus",
};

function letterCase(key: string): string {
  return key.length === 1 ? key.toUpperCase() : key;
}

export function keyName(key: string, platform: Platform): KeyName {
  const platformKeys = platform === "mac" ? MAC_KEYS : OTHER_KEYS;
  return (
    platformKeys[key] ??
    SHARED_KEYS[key] ?? { glyph: letterCase(key), spoken: letterCase(key) }
  );
}

/**
 * Value for aria-keyshortcuts. "Mod" expands to both Meta and Control alternatives
 * because the server renders before the platform is known.
 */
export function ariaKeyShortcuts(keys: readonly string[]): string {
  const spell = (key: string, mod: "Meta" | "Control"): string =>
    key === "Mod" ? mod : (ARIA_KEYS[key] ?? letterCase(key));
  const mac = keys.map((key) => spell(key, "Meta")).join("+");
  if (!keys.includes("Mod")) return mac;
  const other = keys.map((key) => spell(key, "Control")).join("+");
  return `${mac} ${other}`;
}

export function detectPlatform(userAgent: string): Platform {
  return /Mac|iPhone|iPad|iPod/.test(userAgent) ? "mac" : "other";
}
