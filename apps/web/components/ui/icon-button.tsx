"use client";

import type { ComponentPropsWithRef, ReactElement, ReactNode } from "react";
import { cx } from "./class-names";
import { ariaKeyShortcuts } from "./shortcuts";
import { Tooltip, type TooltipSide } from "./tooltip";

export type IconButtonVariant = "quiet" | "secondary" | "primary";
export type IconButtonSize = "sm" | "md" | "lg";

export interface IconButtonProps
  extends Omit<ComponentPropsWithRef<"button">, "aria-label" | "children"> {
  /** The accessible name. Required: an icon alone names nothing. */
  label: string;
  /** The icon. */
  children: ReactNode;
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  /** Keys for the tooltip and aria-keyshortcuts, with "Mod" for Command or Ctrl. */
  shortcut?: readonly string[];
  /** Tooltip content. Defaults to the label; false renders no tooltip. */
  tooltip?: ReactNode;
  tooltipSide?: TooltipSide;
  /** Makes this a toggle button (aria-pressed), such as a list-mode switch in a toolbar. */
  pressed?: boolean;
}

const BASE =
  "inline-flex shrink-0 items-center justify-center rounded-control border transition-[background-color,border-color,color] duration-150 ease-settle disabled:cursor-not-allowed disabled:text-graphite disabled:opacity-60";

const VARIANTS: Record<IconButtonVariant, string> = {
  quiet:
    "border-transparent bg-transparent text-ink not-disabled:hover:bg-tray",
  secondary: "border-rule bg-tray text-ink not-disabled:hover:bg-tray-strong",
  primary:
    "border-transparent bg-signal-hi-ink text-on-signal not-disabled:hover:bg-signal-hi-ink-strong",
};

/** On a phone every icon button is at least 44px square, a finger's width, as DESIGN.md asks. */
const SIZES: Record<IconButtonSize, string> = {
  sm: "size-8 max-sm:size-11 [&_svg]:size-4",
  md: "size-10 max-sm:size-11 [&_svg]:size-[18px]",
  lg: "size-11 [&_svg]:size-5",
};

const PRESSED =
  "border-signal-hi-ink bg-tray text-signal-hi-ink not-disabled:hover:bg-tray-strong";

export function IconButton({
  label,
  children,
  variant = "quiet",
  size = "md",
  shortcut,
  tooltip,
  tooltipSide,
  pressed,
  className,
  type = "button",
  ...rest
}: IconButtonProps): ReactElement {
  const button = (
    <button
      type={type}
      aria-label={label}
      aria-pressed={pressed}
      aria-keyshortcuts={shortcut ? ariaKeyShortcuts(shortcut) : undefined}
      className={cx(
        BASE,
        pressed ? PRESSED : VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );

  if (tooltip === false || tooltip === null) return button;

  return (
    <Tooltip
      content={tooltip ?? label}
      shortcut={shortcut}
      side={tooltipSide}
      describe={false}
    >
      {button}
    </Tooltip>
  );
}
