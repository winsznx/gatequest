import type { ReactElement } from "react";

export function SiteFooter(): ReactElement {
  return (
    <footer className="border-t border-rule">
      <p className="page-width py-5 text-meta text-graphite">
        Drafts and previews run in your browser. Results labelled X Layer are
        read from TapeOut circuits on X Layer mainnet (chain 196).
      </p>
    </footer>
  );
}
