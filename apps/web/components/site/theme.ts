/**
 * Theme choice: "light" and "dark" are explicit, "system" follows the OS. <html>
 * always carries the resolved data-theme ("light" | "dark") so CSS, the dark:
 * variant and scripts can read one attribute.
 */

export type ThemeChoice = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "gatequest-theme";

const DARK_QUERY = "(prefers-color-scheme: dark)";

/**
 * Runs in <head> before first paint (Next guide: preventing flash before
 * hydration). It is the ES5 twin of readStoredChoice() + applyThemeChoice().
 */
export const THEME_INIT_SCRIPT = `(function(){var c="system";try{c=window.localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})||"system"}catch(e){c="system"}var t=c==="light"||c==="dark"?c:window.matchMedia(${JSON.stringify(DARK_QUERY)}).matches?"dark":"light";document.documentElement.setAttribute("data-theme",t)})()`;

const listeners = new Set<() => void>();

/** A choice made while storage is blocked lives only for this page. */
let unsavedChoice: ThemeChoice | null = null;

function readStoredChoice(): ThemeChoice {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

export function getThemeChoice(): ThemeChoice {
  return unsavedChoice ?? readStoredChoice();
}

export function resolveTheme(choice: ThemeChoice): ResolvedTheme {
  if (choice !== "system") return choice;
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

export function getResolvedTheme(): ResolvedTheme {
  return document.documentElement.getAttribute("data-theme") === "dark"
    ? "dark"
    : "light";
}

export function applyThemeChoice(choice: ThemeChoice): void {
  document.documentElement.setAttribute("data-theme", resolveTheme(choice));
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function setThemeChoice(choice: ThemeChoice): void {
  try {
    if (choice === "system") {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_STORAGE_KEY, choice);
    }
    unsavedChoice = null;
  } catch {
    unsavedChoice = choice;
  }
  applyThemeChoice(choice);
  notify();
}

/**
 * For useSyncExternalStore. While anything is subscribed, OS theme changes
 * re-resolve "system", and choices made in other tabs apply here too.
 */
export function subscribeTheme(onChange: () => void): () => void {
  const media = window.matchMedia(DARK_QUERY);
  const handleSystemChange = (): void => {
    if (getThemeChoice() === "system") applyThemeChoice("system");
    onChange();
  };
  const handleStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
    unsavedChoice = null;
    applyThemeChoice(getThemeChoice());
    onChange();
  };

  listeners.add(onChange);
  media.addEventListener("change", handleSystemChange);
  window.addEventListener("storage", handleStorage);
  return () => {
    listeners.delete(onChange);
    media.removeEventListener("change", handleSystemChange);
    window.removeEventListener("storage", handleStorage);
  };
}
