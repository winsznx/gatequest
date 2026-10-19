"use client";

import { type ReactElement, type ReactNode, useSyncExternalStore } from "react";
import { cx } from "./class-names";
import { detectPlatform, keyName, type Platform } from "./shortcuts";

export type KbdTone = "default" | "inverse";

const KBD_BASE =
  "inline-flex h-5 min-w-5 items-center justify-center rounded-chip border px-1 font-sans text-meta-sm font-medium";

const KBD_TONES: Record<KbdTone, string> = {
  default: "border-rule border-b-2 bg-paper text-graphite",
  inverse:
    "border-[color-mix(in_oklab,var(--bench)_35%,transparent)] bg-[color-mix(in_oklab,var(--bench)_12%,transparent)] text-bench",
};

export interface KbdProps {
  children: ReactNode;
  /** "inverse" sits on an --ink surface, such as a tooltip. */
  tone?: KbdTone;
  className?: string;
}

/** One key cap. Keys are words, not machine values, so they use the UI face. */
export function Kbd({
  children,
  tone = "default",
  className,
}: KbdProps): ReactElement {
  return (
    <kbd className={cx(KBD_BASE, KBD_TONES[tone], className)}>{children}</kbd>
  );
}

function subscribeToNothing(): () => void {
  return () => undefined;
}

function readPlatform(): Platform {
  return detectPlatform(window.navigator.userAgent);
}

function serverPlatform(): Platform {
  return "other";
}

/** "other" on the server and during hydration, then the real platform. */
export function usePlatform(): Platform {
  return useSyncExternalStore(subscribeToNothing, readPlatform, serverPlatform);
}

export interface ShortcutProps {
  /** Keys in order, with "Mod" for Command or Ctrl: ["Shift", "Mod", "Z"]. */
  keys: readonly string[];
  tone?: KbdTone;
  className?: string;
}

export function Shortcut({
  keys,
  tone = "default",
  className,
}: ShortcutProps): ReactElement {
  const platform = usePlatform();
  return (
    <span className={cx("inline-flex items-center gap-0.5", className)}>
      {keys.map((key) => {
        const name = keyName(key, platform);
        return (
          <Kbd key={key} tone={tone}>
            <span aria-hidden="true">{name.glyph}</span>
            <span className="sr-only">{name.spoken}</span>
          </Kbd>
        );
      })}
    </span>
  );
}
