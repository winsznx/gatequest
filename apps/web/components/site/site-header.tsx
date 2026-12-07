import Link from "next/link";
import { type ReactElement, Suspense } from "react";
import { IconNand } from "@/components/ui/icons";
import { NavLinks, SiteNav } from "./site-nav";
import { ThemeToggle } from "./theme-toggle";

export function SiteHeader(): ReactElement {
  return (
    <header className="border-b border-rule">
      <div className="page-width flex flex-wrap items-center gap-x-6">
        <Link
          href="/"
          className="flex h-14 items-center gap-2 rounded-control text-ink"
        >
          <IconNand size={24} className="text-signal-hi-ink" />
          <span className="text-h3 tracking-[-0.01em]">GateQuest</span>
        </Link>
        {/* On phones the nav drops to its own row under the brand and theme toggle, and scrolls sideways when it does not fit. */}
        <nav
          aria-label="Main"
          className="order-last -mx-1 flex h-11 w-[calc(100%+0.5rem)] overflow-x-auto [scrollbar-width:none] sm:order-none sm:mx-0 sm:h-14 sm:w-auto sm:overflow-visible [&::-webkit-scrollbar]:hidden"
        >
          {/* usePathname suspends on routes with unknown params under Cache Components. */}
          <Suspense fallback={<NavLinks pathname={null} />}>
            <SiteNav />
          </Suspense>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
