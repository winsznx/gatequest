import { cx } from "./class-names";

export type ButtonVariant = "primary" | "secondary" | "quiet";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonStyleOptions {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
}

const BASE =
  "inline-flex shrink-0 select-none items-center justify-center gap-2 whitespace-nowrap rounded-control border text-control transition-[background-color,border-color,color,translate] duration-150 ease-settle [&_svg]:size-4 [&_svg]:shrink-0 not-disabled:active:translate-y-px disabled:cursor-not-allowed data-loading:cursor-progress data-loading:active:translate-y-0";

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "border-transparent bg-signal-hi-ink text-on-signal not-disabled:hover:bg-signal-hi-ink-strong disabled:border-rule disabled:bg-tray disabled:text-graphite",
  secondary:
    "border-rule bg-tray text-ink not-disabled:hover:bg-tray-strong disabled:bg-transparent disabled:text-graphite",
  quiet:
    "border-transparent bg-transparent text-ink not-disabled:hover:bg-tray disabled:text-graphite",
};

/** On a phone every button is at least 44px tall, a finger's width (WCAG 2.5.5). */
const SIZES: Record<ButtonSize, string> = {
  sm: "h-8 px-3 max-sm:min-h-11",
  md: "h-10 px-4 max-sm:min-h-11",
  lg: "h-12 px-5",
};

/**
 * Button classes for elements that are not a <button>, such as a link that should
 * look like one (see ButtonLink). Lives outside the client module so server
 * components can call it.
 */
export function buttonClassName({
  variant = "secondary",
  size = "md",
  className,
}: ButtonStyleOptions = {}): string {
  return cx(BASE, VARIANTS[variant], SIZES[size], className);
}
