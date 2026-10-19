"use client";

import { type ReactElement, useEffect, useRef, useState } from "react";

interface Token {
  name: string;
  use: string;
}

const COLOR_TOKENS: readonly Token[] = [
  { name: "--bench", use: "Page background" },
  { name: "--paper", use: "Panels, editor canvas" },
  { name: "--tray", use: "Raised surfaces, palette, selected rows" },
  { name: "--tray-strong", use: "Hover on raised surfaces" },
  { name: "--ink", use: "Body text, scene outlines" },
  { name: "--graphite", use: "Secondary text" },
  { name: "--rule", use: "1px borders and dividers" },
  {
    name: "--signal-hi",
    use: "Value 1 and ON fills, active wires, lit lamps",
  },
  {
    name: "--signal-hi-ink",
    use: "Cyan text, primary buttons, focus ring",
  },
  { name: "--signal-hi-ink-strong", use: "Hover on primary buttons" },
  { name: "--on-signal", use: "Text on primary buttons and value 1 pills" },
  { name: "--signal-lo", use: "Value 0 and OFF wires and pins" },
  { name: "--caution", use: "Pending, floating ?, warning lamps" },
  { name: "--caution-ink", use: "Amber text" },
  { name: "--fault", use: "Error fills and icons" },
  { name: "--fault-ink", use: "Error text" },
  { name: "--pass", use: "Positive fills" },
  { name: "--pass-ink", use: "Positive text" },
  { name: "--steel", use: "Scene only: machine bodies" },
  { name: "--steel-deep", use: "Scene only: recesses and shade" },
  { name: "--kraft", use: "Scene only: parcels" },
  { name: "--glass", use: "Scene only: the logic bay window" },
];

type Theme = "light" | "dark";

const THEMES: readonly Theme[] = ["light", "dark"];

function hexOf(channels: readonly number[]): string {
  const bytes = channels.map((unit) =>
    Math.round(Math.min(1, Math.max(0, unit)) * 255)
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${bytes.join("")}`.toUpperCase();
}

function srgbEncode(linear: number): number {
  return linear <= 0.0031308
    ? 12.92 * linear
    : 1.055 * linear ** (1 / 2.4) - 0.055;
}

/** OKLab to gamma-encoded sRGB, with Björn Ottosson's reference matrices. */
function oklabToSrgb(l: number, a: number, b: number): number[] {
  const long = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
    -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
    -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
  ].map(srgbEncode);
}

function withAlpha(hex: string, alpha: number | undefined): string {
  return alpha !== undefined && alpha < 1
    ? `${hex} at ${Math.round(alpha * 100)}%`
    : hex;
}

/**
 * Computed colors arrive as rgb() for plain tokens and oklab() for color-mix()
 * tokens. Both are shown as hex; anything else is shown as computed.
 */
function formatColor(computed: string): string {
  const numbers = (computed.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
  const [first = 0, second = 0, third = 0, alpha] = numbers;
  if (numbers.length < 3) return computed;
  if (computed.startsWith("rgb")) {
    return withAlpha(hexOf([first / 255, second / 255, third / 255]), alpha);
  }
  if (computed.startsWith("oklab(")) {
    return withAlpha(hexOf(oklabToSrgb(first, second, third)), alpha);
  }
  return computed;
}

function swatchKey(token: string, theme: Theme): string {
  return `${token}:${theme}`;
}

/**
 * Reads each token's resolved value from the browser after mount, so the
 * numbers shown are the ones globals.css actually produces.
 */
export function TokenTable(): ReactElement {
  const listRef = useRef<HTMLUListElement>(null);
  const [resolved, setResolved] = useState<Record<string, string>>({});

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const values: Record<string, string> = {};
    for (const swatch of list.querySelectorAll<HTMLElement>("[data-swatch]")) {
      const key = swatch.dataset.swatch;
      if (key)
        values[key] = formatColor(getComputedStyle(swatch).backgroundColor);
    }
    setResolved(values);
  }, []);

  return (
    <ul
      ref={listRef}
      className="divide-y divide-rule rounded-panel border border-rule bg-paper"
    >
      {COLOR_TOKENS.map((token) => (
        <li
          key={token.name}
          className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1 px-4 py-3 md:grid-cols-[auto_minmax(0,18rem)_minmax(0,1fr)]"
        >
          <div
            aria-hidden="true"
            className="row-span-2 flex gap-1 md:row-span-1"
          >
            {THEMES.map((theme) => (
              <span
                key={theme}
                data-theme={theme}
                className="block rounded-chip border border-rule bg-bench p-1"
              >
                <span
                  data-swatch={swatchKey(token.name, theme)}
                  className="block size-7 rounded-[2px] border border-ink/10"
                  style={{ backgroundColor: `var(${token.name})` }}
                />
              </span>
            ))}
          </div>
          <div className="min-w-0">
            <code className="text-meta text-ink">{token.name}</code>
            <div className="font-mono text-meta-sm text-graphite">
              <span className="sr-only">Light </span>
              {resolved[swatchKey(token.name, "light")] ?? "…"}
              <span aria-hidden="true"> / </span>
              <span className="sr-only">, dark </span>
              {resolved[swatchKey(token.name, "dark")] ?? "…"}
            </div>
          </div>
          <div className="col-start-2 text-meta text-graphite md:col-start-auto">
            {token.use}
          </div>
        </li>
      ))}
    </ul>
  );
}
