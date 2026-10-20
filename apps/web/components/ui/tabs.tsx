"use client";

import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useId,
  useState,
} from "react";
import { cx } from "./class-names";

export interface TabItem {
  id: string;
  label: ReactNode;
  content: ReactNode;
  disabled?: boolean;
}

export interface TabsProps {
  items: readonly TabItem[];
  /** Names the tab list for screen readers, such as "Workshop tools". */
  label: string;
  /** Controlled selection. Leave undefined to let Tabs manage it. */
  value?: string;
  defaultValue?: string;
  onValueChange?: (id: string) => void;
  /** Tabs share the full width, as in the mobile tray (Wire, Test, X Layer). */
  fit?: boolean;
  className?: string;
  panelClassName?: string;
}

function tabFor(
  key: string,
  index: number,
  enabled: readonly TabItem[],
): TabItem | undefined {
  const last = enabled.length - 1;
  switch (key) {
    case "ArrowRight":
      return enabled[index >= last ? 0 : index + 1];
    case "ArrowLeft":
      return enabled[index <= 0 ? last : index - 1];
    case "Home":
      return enabled[0];
    case "End":
      return enabled[last];
    default:
      return undefined;
  }
}

/**
 * WAI-ARIA tabs with automatic activation: arrow keys, Home and End move and
 * select. Inactive panels stay mounted (hidden), so a wiring board keeps its
 * state while another tab is open.
 */
export function Tabs({
  items,
  label,
  value,
  defaultValue,
  onValueChange,
  fit = false,
  className,
  panelClassName,
}: TabsProps): ReactElement {
  const baseId = useId();
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue);
  const enabled = items.filter((item) => !item.disabled);
  const requested = value ?? uncontrolledValue;
  const activeId = enabled.some((item) => item.id === requested)
    ? requested
    : enabled[0]?.id;

  const tabId = (id: string): string => `${baseId}-tab-${id}`;
  const panelId = (id: string): string => `${baseId}-panel-${id}`;

  function select(id: string): void {
    if (value === undefined) setUncontrolledValue(id);
    if (id !== activeId) onValueChange?.(id);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const index = enabled.findIndex((item) => item.id === activeId);
    const target = tabFor(event.key, index, enabled);
    if (!target) return;
    event.preventDefault();
    select(target.id);
    document.getElementById(tabId(target.id))?.focus();
  }

  return (
    <div className={className}>
      <div
        role="tablist"
        aria-label={label}
        onKeyDown={handleKeyDown}
        className={cx("flex border-b border-rule", !fit && "gap-1")}
      >
        {items.map((item) => {
          const selected = item.id === activeId;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={tabId(item.id)}
              aria-selected={selected}
              aria-controls={panelId(item.id)}
              tabIndex={selected ? 0 : -1}
              disabled={item.disabled}
              onClick={() => select(item.id)}
              className={cx(
                "relative -mb-px inline-flex h-10 items-center justify-center gap-2 px-3 text-control transition-colors duration-150 disabled:cursor-not-allowed disabled:text-graphite/60 max-sm:h-11",
                fit && "flex-1",
                selected
                  ? "text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-signal-hi-ink"
                  : "text-graphite not-disabled:hover:text-ink",
              )}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      {items.map((item) => (
        <div
          key={item.id}
          role="tabpanel"
          id={panelId(item.id)}
          aria-labelledby={tabId(item.id)}
          hidden={item.id !== activeId}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the WAI-ARIA tabs pattern makes the panel a tab stop so keyboard users reach panels that hold only text
          tabIndex={0}
          className={panelClassName}
        >
          {item.content}
        </div>
      ))}
    </div>
  );
}
