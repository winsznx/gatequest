import type { ReactElement } from "react";
import { ButtonLink } from "@/components/ui/button-link";

export default function HomePage(): ReactElement {
  return (
    <div className="page-width py-16 md:py-24">
      <h1 className="text-h1 md:text-h1-lg">GateQuest</h1>
      <p className="mt-4 max-w-prose text-graphite">
        Wire a logic circuit, watch it move a machine, and reuse circuits other
        people published on X Layer.
      </p>
      <p className="mt-2 max-w-prose text-graphite">
        The workshop is still being assembled. The style guide shows the parts
        it is built from.
      </p>
      <div className="mt-8">
        <ButtonLink href="/styleguide">Open the style guide</ButtonLink>
      </div>
    </div>
  );
}
