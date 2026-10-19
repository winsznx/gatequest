import type { ReactElement, ReactNode, SVGProps } from "react";
import { cx } from "./class-names";

/**
 * Hand-drawn 24px icons on a 1.5px stroke, matching the scenes' outline weight.
 * Icons are decorative (aria-hidden); the control that holds one carries the name.
 */

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  /** Width and height in px. A CSS size (size-5, [&_svg]:size-4) overrides it. */
  size?: number;
}

function IconBase({
  size = 16,
  children,
  ...props
}: IconProps & { children: ReactNode }): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

/** Distinctive-shape NAND with its inversion bubble. The GateQuest mark. */
export function IconNand(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M1.5 9h5M1.5 15h5" />
      <path d="M6.5 5.5h4.25a6.5 6.5 0 0 1 0 13H6.5Z" />
      <circle cx="19.25" cy="12" r="2" />
      <path d="M21.25 12h1.25" />
    </IconBase>
  );
}

/** A DIP chip: body, notch and pin legs. Published modules are drawn this way. */
export function IconChip(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <rect x="6.5" y="3.5" width="11" height="17" rx="1.5" />
      <path d="M10.5 3.5a1.5 1.5 0 0 0 3 0" />
      <path d="M3 7.5h3.5M3 12h3.5M3 16.5h3.5M17.5 7.5H21M17.5 12H21M17.5 16.5H21" />
    </IconBase>
  );
}

export function IconSun(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.75v1.5M12 19.75v1.5M2.75 12h1.5M19.75 12h1.5M5.46 5.46l1.06 1.06M17.48 17.48l1.06 1.06M5.46 18.54l1.06-1.06M17.48 6.52l1.06-1.06" />
    </IconBase>
  );
}

export function IconMoon(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M19.5 14.6A8 8 0 0 1 9.4 4.5a8 8 0 1 0 10.1 10.1Z" />
    </IconBase>
  );
}

/** Half-filled disc: follow the system theme. */
export function IconContrast(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4a8 8 0 0 1 0 16Z" fill="currentColor" />
    </IconBase>
  );
}

export function IconCopy(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <rect x="8.5" y="8.5" width="11.5" height="11.5" rx="1.75" />
      <path d="M15.5 8.5V5.75A1.75 1.75 0 0 0 13.75 4h-8A1.75 1.75 0 0 0 4 5.75v8a1.75 1.75 0 0 0 1.75 1.75H8.5" />
    </IconBase>
  );
}

export function IconCheck(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </IconBase>
  );
}

export function IconClose(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </IconBase>
  );
}

/** Round: neutral information. */
export function IconInfo(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5" />
      <circle cx="12" cy="7.75" r="0.6" fill="currentColor" />
    </IconBase>
  );
}

/** Triangle: something needs attention. */
export function IconCaution(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M10.27 4.5a2 2 0 0 1 3.46 0l7.36 12.75a2 2 0 0 1-1.73 3H4.64a2 2 0 0 1-1.73-3Z" />
      <path d="M12 10v4" />
      <circle cx="12" cy="17" r="0.6" fill="currentColor" />
    </IconBase>
  );
}

/** Octagon: something failed. */
export function IconFault(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M8.27 3h7.46L21 8.27v7.46L15.73 21H8.27L3 15.73V8.27Z" />
      <path d="m9.5 9.5 5 5M14.5 9.5l-5 5" />
    </IconBase>
  );
}

/** Round with a tick: a check passed. */
export function IconPass(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.25 2.75 2.75L16 9.75" />
    </IconBase>
  );
}

export function IconExternal(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M14 4h6v6M20 4l-8.5 8.5" />
      <path d="M18 14v4.25A1.75 1.75 0 0 1 16.25 20h-10.5A1.75 1.75 0 0 1 4 18.25V7.75A1.75 1.75 0 0 1 5.75 6H10" />
    </IconBase>
  );
}

/** Spins by default. Reduced motion slows it rather than stopping it (globals.css). */
export function IconSpinner({ className, ...props }: IconProps): ReactElement {
  return (
    <IconBase className={cx("animate-spin", className)} {...props}>
      <circle cx="12" cy="12" r="8" opacity="0.25" />
      <path d="M20 12a8 8 0 0 0-8-8" />
    </IconBase>
  );
}

/** A browser window: computed here, in this browser. */
export function IconBrowser(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M3 9h18" />
      <circle cx="6" cy="6.75" r="0.6" fill="currentColor" />
      <circle cx="8.25" cy="6.75" r="0.6" fill="currentColor" />
    </IconBase>
  );
}

/** A browser window holding two modules: a composition previewed locally. */
export function IconBrowserModules(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M3 9h18" />
      <rect x="6.5" y="12" width="4" height="4.5" rx="0.75" />
      <rect x="13.5" y="12" width="4" height="4.5" rx="0.75" />
      <path d="M10.5 14.25h3" />
    </IconBase>
  );
}

/** A block: read from a published circuit on chain. */
export function IconBlock(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9Z" />
      <path d="m4 7.5 8 4.5 8-4.5M12 12v9" />
    </IconBase>
  );
}

/** A block with an owner badge: the circuit you taped out. */
export function IconBlockUser(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="m10 2.75 6.5 3.75v6.5M10 17.5l-6.5-3.75v-7.25L10 2.75" />
      <path d="M3.5 6.5 10 10.25l6.5-3.75M10 10.25v7.25" />
      <circle cx="17.5" cy="17.5" r="3.5" />
      <circle cx="17.5" cy="17.5" r="1" fill="currentColor" />
    </IconBase>
  );
}

/** A block containing a block: a parent circuit with a REF inside. */
export function IconBlockNested(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="m12 2.5 8.5 4.75v9.5L12 21.5l-8.5-4.75v-9.5Z" />
      <path d="m12 9.25 3.25 1.85v3.7L12 16.65l-3.25-1.85v-3.7Z" />
      <path d="M8.75 11.1 12 12.95l3.25-1.85M12 12.95v3.7" />
    </IconBase>
  );
}

export function IconSlashCircle(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="m5.75 5.75 12.5 12.5" />
    </IconBase>
  );
}

export function IconUndo(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </IconBase>
  );
}

export function IconRedo(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="m15 14 5-5-5-5" />
      <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
    </IconBase>
  );
}

export function IconPlus(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M12 5v14M5 12h14" />
    </IconBase>
  );
}

export function IconMinus(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M5 12h14" />
    </IconBase>
  );
}

export function IconTrash(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M4 7h16M10 11v6M14 11v6" />
      <path d="m6 7 .95 12.4A1.75 1.75 0 0 0 8.7 21h6.6a1.75 1.75 0 0 0 1.75-1.6L18 7" />
      <path d="M9 7V4.75A1.75 1.75 0 0 1 10.75 3h2.5A1.75 1.75 0 0 1 15 4.75V7" />
    </IconBase>
  );
}

/** Four corners: fit the board to the view. */
export function IconFitView(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M4 9V5.75A1.75 1.75 0 0 1 5.75 4H9M15 4h3.25A1.75 1.75 0 0 1 20 5.75V9M20 15v3.25A1.75 1.75 0 0 1 18.25 20H15M9 20H5.75A1.75 1.75 0 0 1 4 18.25V15" />
    </IconBase>
  );
}

export function IconList(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.75" cy="6" r="0.75" fill="currentColor" />
      <circle cx="4.75" cy="12" r="0.75" fill="currentColor" />
      <circle cx="4.75" cy="18" r="0.75" fill="currentColor" />
    </IconBase>
  );
}

export function IconChevronDown(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="m6 9 6 6 6-6" />
    </IconBase>
  );
}

export function IconChevronRight(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="m9 6 6 6-6 6" />
    </IconBase>
  );
}

export function IconSearch(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.4-4.4" />
    </IconBase>
  );
}

export function IconUpload(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5" />
      <path d="M4 15v3.25A1.75 1.75 0 0 0 5.75 20h12.5A1.75 1.75 0 0 0 20 18.25V15" />
    </IconBase>
  );
}

export function IconLink(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
    </IconBase>
  );
}

export function IconWallet(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M17 6.5V5a1.75 1.75 0 0 0-1.75-1.75H5.5A2.5 2.5 0 0 0 3 5.75v12.5a2.5 2.5 0 0 0 2.5 2.5h13a2.5 2.5 0 0 0 2.5-2.5v-9.5a2.25 2.25 0 0 0-2.25-2.25H5.5" />
      <circle cx="16.5" cy="13.5" r="1" fill="currentColor" />
    </IconBase>
  );
}

export function IconPlay(props: IconProps): ReactElement {
  return (
    <IconBase {...props}>
      <path d="M8 5.5v13l10.5-6.5Z" />
    </IconBase>
  );
}
