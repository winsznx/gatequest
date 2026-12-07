import { type ReactElement, Suspense } from "react";
import { FooterLinks, FooterNav } from "./footer-nav";
import { ThemeToggle } from "./theme-toggle";

/**
 * Reference pages, the repository, the theme and the non-affiliation line. Its height is
 * --site-footer-h, which the home page's last screen subtracts from the viewport.
 */
export function SiteFooter(): ReactElement {
  return (
    <footer className="min-h-(--site-footer-h) border-t border-rule">
      <div className="page-width flex min-h-(--site-footer-h) flex-wrap items-center gap-x-6 gap-y-1 py-2">
        <nav aria-label="More" className="-ml-2 flex min-w-0">
          <Suspense fallback={<FooterLinks pathname={null} />}>
            <FooterNav />
          </Suspense>
        </nav>
        <p className="text-meta text-graphite md:ml-auto">
          Not affiliated with OKX, X Layer or TapeOut.
        </p>
        <ThemeToggle />
      </div>
    </footer>
  );
}
