"use client";

import {
  type ReactElement,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { IconButton } from "@/components/ui/icon-button";
import { IconContrast, IconMoon, IconSun } from "@/components/ui/icons";
import {
  applyThemeChoice,
  getResolvedTheme,
  getThemeChoice,
  type ResolvedTheme,
  resolveTheme,
  setThemeChoice,
  subscribeTheme,
  type ThemeChoice,
} from "./theme";

const NEXT_CHOICE: Record<ThemeChoice, ThemeChoice> = {
  system: "light",
  light: "dark",
  dark: "system",
};

const CHOICE_NAMES: Record<ThemeChoice, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

function describeTheme(choice: ThemeChoice, resolved: ResolvedTheme): string {
  return choice === "system" ? `System (${resolved})` : CHOICE_NAMES[choice];
}

function serverChoice(): ThemeChoice {
  return "system";
}

function serverResolvedTheme(): ResolvedTheme {
  return "light";
}

/** Cycles System, Light, Dark. The choice persists in localStorage when allowed. */
export function ThemeToggle(): ReactElement {
  const choice = useSyncExternalStore(
    subscribeTheme,
    getThemeChoice,
    serverChoice,
  );
  const resolved = useSyncExternalStore(
    subscribeTheme,
    getResolvedTheme,
    serverResolvedTheme,
  );
  const [announcement, setAnnouncement] = useState("");

  // In development, React's Strict Mode remount resets <html> to the attributes
  // it renders, dropping the data-theme the inline script set. Put it back
  // before paint. In production this is a no-op.
  useLayoutEffect(() => {
    applyThemeChoice(getThemeChoice());
  }, []);

  function cycleTheme(): void {
    const next = NEXT_CHOICE[choice];
    setThemeChoice(next);
    setAnnouncement(`Theme: ${describeTheme(next, resolveTheme(next))}`);
  }

  const current = describeTheme(choice, resolved);
  const icon =
    choice === "system" ? (
      <IconContrast />
    ) : choice === "light" ? (
      <IconSun />
    ) : (
      <IconMoon />
    );

  return (
    <>
      <IconButton
        label={`Theme: ${current}`}
        tooltip={`Theme: ${current}. Next: ${CHOICE_NAMES[NEXT_CHOICE[choice]]}`}
        tooltipSide="bottom"
        onClick={cycleTheme}
      >
        {icon}
      </IconButton>
      <output aria-live="polite" className="sr-only">
        {announcement}
      </output>
    </>
  );
}
