"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/** The shown page's first heading. Pages Next keeps hidden in <Activity> stay in <main> too. */
function visibleHeading(main: HTMLElement): HTMLElement | null {
  for (const heading of main.querySelectorAll<HTMLElement>("h1")) {
    if (heading.checkVisibility()) return heading;
  }
  return null;
}

/**
 * Moves focus into the page a client navigation shows. Next leaves focus where it was, and
 * the link that had it usually belongs to the page now hidden, so focus would fall back to
 * <body> and the next Tab would leave the page. The new page's heading takes focus instead,
 * or <main> while the page has none yet. A first load keeps the browser's own start.
 */
export function RouteFocus(): null {
  const pathname = usePathname();
  const shown = useRef<string | null>(null);

  // Navigation, including the browser's back and forward buttons, has no event of its own
  // to handle, so this follows the pathname.
  useEffect(() => {
    const previous = shown.current;
    shown.current = pathname;
    if (previous === null || previous === pathname) return;
    const main = document.getElementById("main");
    if (main === null) return;
    const active = document.activeElement;
    // Something on the new page already took focus.
    if (
      active instanceof HTMLElement &&
      active !== main &&
      main.contains(active) &&
      active.checkVisibility()
    ) {
      return;
    }
    const target = visibleHeading(main) ?? main;
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
  }, [pathname]);

  return null;
}
