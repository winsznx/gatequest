import type { ReactElement, ReactNode } from "react";
import { cx } from "@/components/ui/class-names";
import { styles } from "./scene-styles";

/** Every scene is drawn on the same 16:9 board, so overlays share one coordinate system. */
export const SCENE_WIDTH = 640;
export const SCENE_HEIGHT = 360;

export function sceneX(x: number): string {
  return `${(x / SCENE_WIDTH) * 100}%`;
}

export function sceneY(y: number): string {
  return `${(y / SCENE_HEIGHT) * 100}%`;
}

interface SceneCanvasProps {
  /** One short sentence naming what the drawing shows. The frame narrates the state. */
  label: string;
  children: ReactNode;
  /** HTML laid over the drawing (labels, the logic bay), so text stays crisp at any size. */
  overlay?: ReactNode;
}

export function SceneCanvas({
  label,
  children,
  overlay,
}: SceneCanvasProps): ReactElement {
  return (
    <div
      className="@container/scene relative w-full"
      style={{ aspectRatio: `${SCENE_WIDTH} / ${SCENE_HEIGHT}` }}
    >
      <svg
        viewBox={`0 0 ${SCENE_WIDTH} ${SCENE_HEIGHT}`}
        className={cx(styles.drawing, "absolute inset-0 size-full")}
        role="img"
        aria-label={label}
      >
        {children}
      </svg>
      {overlay ? (
        <div className="pointer-events-none absolute inset-0">{overlay}</div>
      ) : null}
    </div>
  );
}

type Anchor = "center" | "above" | "below";

const ANCHOR_CLASS: Record<Anchor, string> = {
  center: "-translate-x-1/2 -translate-y-1/2",
  above: "-translate-x-1/2 -translate-y-full",
  below: "-translate-x-1/2",
};

interface PlacedProps {
  /** Scene coordinates of the anchor point. */
  x: number;
  y: number;
  anchor?: Anchor;
  /** Re-enables pointer events for a control inside the overlay. */
  interactive?: boolean;
  children: ReactNode;
}

export function Placed({
  x,
  y,
  anchor = "center",
  interactive = false,
  children,
}: PlacedProps): ReactElement {
  return (
    <div
      className={cx(
        "absolute",
        ANCHOR_CLASS[anchor],
        interactive && "pointer-events-auto",
      )}
      style={{ left: sceneX(x), top: sceneY(y) }}
    >
      {children}
    </div>
  );
}

/** A letter plate on a sensor. Decorative: the switch below it carries the name. */
export function PostPlate({
  x,
  y,
  letter,
}: {
  x: number;
  y: number;
  letter: string;
}): ReactElement {
  return (
    <Placed x={x} y={y}>
      <span
        aria-hidden="true"
        className="flex size-5 items-center justify-center rounded-chip border border-ink bg-paper text-meta-sm font-semibold text-ink"
      >
        {letter}
      </span>
    </Placed>
  );
}
