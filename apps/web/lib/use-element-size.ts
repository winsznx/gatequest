import { type RefObject, useLayoutEffect, useState } from "react";
import type { Size } from "./editor-geometry";

/**
 * The element's size in whole CSS pixels, kept current with a ResizeObserver.
 * Null until the first measurement, which happens before the first paint on
 * the client; the server never measures.
 */
export function useElementSize(
  ref: RefObject<HTMLElement | null>,
): Size | null {
  const [size, setSize] = useState<Size | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = (width: number, height: number): void => {
      setSize((current) =>
        current?.width === width && current.height === height
          ? current
          : { width, height },
      );
    };
    update(element.clientWidth, element.clientHeight);
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      update(
        Math.round(entry.contentRect.width),
        Math.round(entry.contentRect.height),
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);

  return size;
}
