import Link from "next/link";
import { type ReactElement, Suspense } from "react";
import { buttonClassName } from "@/components/ui/button-styles";
import { IconNand } from "@/components/ui/icons";
import { NavLinks, SiteNav } from "./site-nav";

/**
 * One slim row on every width: the brand, three links and, from sm, the one call to action. Its
 * height is --site-header-h, which the home page's first screen subtracts from the viewport.
 */
export function SiteHeader(): ReactElement {
  return (
    <header className="h-(--site-header-h) border-b border-rule">
      <div className="page-width flex h-full items-center gap-x-3 sm:gap-x-6">
        <Link
          href="/"
          className="flex h-full shrink-0 items-center gap-2 rounded-control text-ink"
        >
          <IconNand size={24} className="text-signal-hi-ink" />
          <span className="text-h3 tracking-[-0.01em]">GateQuest</span>
        </Link>
        <nav
          aria-label="Main"
          className="flex h-full min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {/* usePathname suspends on routes with unknown params under Cache Components. */}
          <Suspense fallback={<NavLinks pathname={null} />}>
            <SiteNav />
          </Suspense>
        </nav>
        <Link
          href="/play/loading-gate"
          className={buttonClassName({
            variant: "primary",
            size: "sm",
            className: "ml-auto max-sm:hidden",
          })}
        >
          Run the machine
        </Link>
      </div>
    </header>
  );
}
