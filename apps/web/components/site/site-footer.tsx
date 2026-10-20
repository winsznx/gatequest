import type { ReactElement } from "react";

export function SiteFooter(): ReactElement {
  return (
    <footer className="border-t border-rule">
      <div className="page-width py-5">
        <p className="max-w-measure text-meta text-graphite">
          Drafts and previews run in your browser. Results labelled X Layer are
          read from TapeOut circuits on X Layer mainnet (chain 196).
        </p>
      </div>
    </footer>
  );
}
