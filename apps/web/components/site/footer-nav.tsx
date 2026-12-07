"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactElement } from "react";
import { cx } from "@/components/ui/class-names";
import { IconExternal } from "@/components/ui/icons";
import { currentFor, MORE_ITEMS } from "./site-nav";

const REPO_URL = "https://github.com/winsznx/gatequest";

const LINK =
  "inline-flex min-h-11 items-center gap-1 px-2 text-meta transition-colors duration-150 sm:min-h-8";

/** Rendered without a pathname as the Suspense fallback, so links never wait. */
export function FooterLinks({
  pathname,
}: {
  pathname: string | null;
}): ReactElement {
  return (
    <ul className="flex flex-wrap items-center">
      {MORE_ITEMS.map((item) => {
        const current = currentFor(pathname, item);
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={current}
              className={cx(
                LINK,
                current
                  ? "text-ink underline decoration-signal-hi-ink decoration-2 underline-offset-4"
                  : "text-graphite hover:text-ink",
              )}
            >
              {item.label}
            </Link>
          </li>
        );
      })}
      <li>
        <a
          href={REPO_URL}
          target="_blank"
          rel="noreferrer"
          className={cx(LINK, "text-graphite hover:text-ink")}
        >
          Source on GitHub
          <IconExternal size={12} aria-hidden="true" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      </li>
    </ul>
  );
}

export function FooterNav(): ReactElement {
  return <FooterLinks pathname={usePathname()} />;
}
