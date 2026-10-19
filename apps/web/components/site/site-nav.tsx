"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactElement } from "react";
import { cx } from "@/components/ui/class-names";

interface NavItem {
  href: string;
  label: string;
  /** Path prefixes that count as being inside this section. */
  sections: readonly string[];
}

const NAV_ITEMS: readonly NavItem[] = [
  { href: "/play/loading-gate", label: "Play", sections: ["/play"] },
  { href: "/modules", label: "Modules", sections: ["/modules", "/m"] },
  { href: "/import", label: "Import", sections: ["/import"] },
  { href: "/proof", label: "Proof", sections: ["/proof"] },
];

type Current = "page" | "true" | undefined;

function currentFor(pathname: string | null, item: NavItem): Current {
  if (pathname === null) return undefined;
  if (pathname === item.href) return "page";
  const inside = item.sections.some(
    (section) => pathname === section || pathname.startsWith(`${section}/`),
  );
  return inside ? "true" : undefined;
}

/** Rendered without a pathname as the Suspense fallback, so links never wait. */
export function NavLinks({
  pathname,
}: {
  pathname: string | null;
}): ReactElement {
  return (
    <ul className="-ml-3 flex h-full items-stretch sm:ml-0">
      {NAV_ITEMS.map((item) => {
        const current = currentFor(pathname, item);
        return (
          <li key={item.href} className="flex">
            <Link
              href={item.href}
              aria-current={current}
              className={cx(
                "relative inline-flex items-center px-3 text-control transition-colors duration-150",
                current
                  ? "text-ink after:absolute after:inset-x-3 after:-bottom-px after:h-0.5 after:bg-signal-hi-ink"
                  : "text-graphite hover:text-ink",
              )}
            >
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function SiteNav(): ReactElement {
  return <NavLinks pathname={usePathname()} />;
}
