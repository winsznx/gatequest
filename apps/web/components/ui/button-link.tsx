import Link from "next/link";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import {
  type ButtonSize,
  type ButtonVariant,
  buttonClassName,
} from "./button-styles";

export interface ButtonLinkProps
  extends Omit<ComponentProps<typeof Link>, "className"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
  className?: string;
}

/** A navigation link drawn as a button. Use Button for actions. */
export function ButtonLink({
  variant = "secondary",
  size = "md",
  icon,
  className,
  children,
  ...rest
}: ButtonLinkProps): ReactElement {
  return (
    <Link className={buttonClassName({ variant, size, className })} {...rest}>
      {icon}
      {children}
    </Link>
  );
}
