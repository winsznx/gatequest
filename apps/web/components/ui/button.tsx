"use client";

import type {
  ComponentPropsWithRef,
  MouseEvent,
  ReactElement,
  ReactNode,
} from "react";
import {
  type ButtonSize,
  type ButtonVariant,
  buttonClassName,
} from "./button-styles";
import { IconSpinner } from "./icons";

export interface ButtonProps extends ComponentPropsWithRef<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Leading icon. Replaced by a spinner while loading. */
  icon?: ReactNode;
  /**
   * Shows a spinner, sets aria-busy and ignores clicks. The button keeps focus,
   * unlike disabled, so keyboard users stay where they were.
   */
  loading?: boolean;
  /** Text while loading, such as "Checking on X Layer". Defaults to the children. */
  loadingLabel?: ReactNode;
}

export function Button({
  variant = "secondary",
  size = "md",
  icon,
  loading = false,
  loadingLabel,
  className,
  children,
  onClick,
  type = "button",
  ...rest
}: ButtonProps): ReactElement {
  function handleClick(event: MouseEvent<HTMLButtonElement>): void {
    if (loading) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  }

  return (
    <button
      type={type}
      className={buttonClassName({ variant, size, className })}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      data-loading={loading || undefined}
      onClick={handleClick}
      {...rest}
    >
      {loading ? <IconSpinner /> : icon}
      {loading && loadingLabel !== undefined ? loadingLabel : children}
    </button>
  );
}
