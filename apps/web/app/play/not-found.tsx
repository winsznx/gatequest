import type { ReactElement } from "react";
import { ButtonLink } from "@/components/ui/button-link";
import { MissionSteps } from "@/components/workshop/mission-steps";

export default function MissionNotFound(): ReactElement {
  return (
    <div className="page-width py-12 md:py-16">
      <div className="max-w-measure">
        <h1 className="text-h1">There is no mission at this address</h1>
        <p className="mt-2 text-graphite">
          Pick one of the three missions, or bring your own circuit from
          CircuitVerse.
        </p>
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <MissionSteps current={null} />
        <ButtonLink href="/play/free" variant="quiet">
          Free play
        </ButtonLink>
      </div>
    </div>
  );
}
