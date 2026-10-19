import type { ReactElement, ReactNode } from "react";
import { ExampleBadge } from "./example-badge";

type Theme = "light" | "dark";

const THEMES: readonly Theme[] = ["light", "dark"];

const THEME_NAMES: Record<Theme, string> = { light: "Light", dark: "Dark" };

/**
 * Renders the same parts twice, once per theme. Tokens use light-dark(), so
 * data-theme on each frame re-resolves them whatever the page theme is.
 */
export function ThemePair({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {THEMES.map((theme) => (
        <div
          key={theme}
          data-theme={theme}
          className="min-w-0 rounded-panel border border-rule bg-bench text-ink"
        >
          <div className="flex items-center justify-between gap-3 border-b border-rule px-4 py-2">
            <span className="text-meta font-medium">{THEME_NAMES[theme]}</span>
            <ExampleBadge />
          </div>
          <div className="space-y-6 p-4 md:p-6">{children}</div>
        </div>
      ))}
    </div>
  );
}

export function DemoRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div>
      <div className="mb-2 text-meta text-graphite">{label}</div>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </div>
  );
}
