"use client";

import type { ReactElement } from "react";
import { SourceLabel } from "@/components/ui/source-label";
import { reserveStickyBottom } from "@/components/ui/sticky-bottom";
import {
  actuation,
  type MachineState,
  narrate,
  packedInputs,
} from "@/lib/machine-state";

/**
 * The cause-and-effect sentence, pinned under the workshop. It is narrate(state) and the
 * actuation source, the same values that move the scene. The scene already announces
 * changes to screen readers, so this copy is not a live region.
 */
export function CauseEffectStrip({
  state,
}: {
  state: MachineState;
}): ReactElement {
  const { source } = actuation(state);
  return (
    <section
      ref={reserveStickyBottom}
      aria-label="Cause and effect"
      className="sticky bottom-0 z-10 border-t border-rule bg-paper"
    >
      <div className="page-width flex flex-wrap items-center gap-x-3 gap-y-0.5 py-2 sm:py-2.5">
        {/* The sentence already names its source in words; on a phone the label would add a line. */}
        <SourceLabel source={source} size="sm" className="max-sm:hidden" />
        <p className="min-w-0 flex-1 basis-64 text-meta text-ink">
          {narrate(state)}
        </p>
        <p className="text-meta-sm text-graphite">
          Packed input{" "}
          <span className="font-mono text-ink">{packedInputs(state)}</span>
        </p>
      </div>
    </section>
  );
}
