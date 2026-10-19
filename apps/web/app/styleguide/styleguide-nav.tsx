import Link from "next/link";
import type { ReactElement } from "react";
import { cx } from "@/components/ui/class-names";

const PAGES = [
  { href: "/styleguide", label: "Parts" },
  { href: "/styleguide/machines", label: "Machine scenes" },
  { href: "/styleguide/editor", label: "Circuit editor" },
] as const;

export type StyleguidePath = (typeof PAGES)[number]["href"];

/** Moves between the three style guide pages. Each page names itself as current. */
export function StyleguideNav({
  current,
}: {
  current: StyleguidePath;
}): ReactElement {
  return (
    <div className="page-width pt-6 md:pt-8">
      <nav aria-label="Style guide pages" className="border-b border-rule">
        <ul className="-ml-3 flex flex-wrap">
          {PAGES.map((page) => {
            const active = page.href === current;
            return (
              <li key={page.href} className="flex">
                <Link
                  href={page.href}
                  aria-current={active ? "page" : undefined}
                  className={cx(
                    "relative -mb-px inline-flex h-10 items-center px-3 text-control transition-colors duration-150",
                    active
                      ? "text-ink after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:bg-signal-hi-ink"
                      : "text-graphite hover:text-ink",
                  )}
                >
                  {page.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
