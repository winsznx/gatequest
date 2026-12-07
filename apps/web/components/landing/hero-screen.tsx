import type { ReactElement } from "react";
import { ButtonLink } from "@/components/ui/button-link";
import { HeroMachine } from "./hero-machine";
import { LEAD, Screen, ScreenLabel } from "./screen";

/**
 * Screen 1. Words left and the working machine right from lg; on a phone the headline, the
 * line, the machine and the button, in that order, on one screen. The machine is capped by the
 * viewport's height as well as its column, so on a short screen it shrinks before the words do.
 */
export function HeroScreen(): ReactElement {
  return (
    <Screen labelledBy="hero-heading" fit="first">
      <div className="grid items-center gap-x-[clamp(2rem,4vw,4.5rem)] gap-y-[clamp(0.75rem,2.2svh,1.5rem)] [grid-template-areas:'text'_'machine'_'cta'] lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:[grid-template-areas:'text_machine'_'cta_machine']">
        <div className="[grid-area:text] lg:self-end">
          <ScreenLabel>Digital logic lab on X&nbsp;Layer</ScreenLabel>
          <h1
            id="hero-heading"
            className="mt-[clamp(0.5rem,1.2svh,1rem)] text-balance font-semibold tracking-[-0.03em] text-[min(clamp(2.125rem,1.2rem+3.3vw,4.25rem),8.5svh)] leading-[1.03]"
          >
            Your class circuit, running a real machine.
          </h1>
          <p
            className={`${LEAD} mt-[clamp(0.5rem,1.6svh,1.25rem)] max-w-[34em]`}
          >
            Wire logic from NAND gates, then plug in circuits other people
            built. No wallet. No sign-up.
          </p>
        </div>
        <div className="mx-auto w-full [grid-area:machine] max-w-[calc((100svh-var(--site-header-h)-24.5rem)*1.78)] lg:max-w-[calc((100svh-var(--site-header-h)-11.5rem)*1.78)]">
          <HeroMachine />
        </div>
        <div className="flex flex-wrap gap-3 [grid-area:cta] lg:self-start">
          <ButtonLink href="/play/loading-gate" variant="primary" size="lg">
            Run the machine
          </ButtonLink>
          <ButtonLink href="/teach" variant="secondary" size="lg">
            For teachers
          </ButtonLink>
        </div>
      </div>
    </Screen>
  );
}
