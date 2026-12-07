import type { ReactElement } from "react";
import { ButtonLink } from "@/components/ui/button-link";
import { HEADLINE_XL, Screen } from "./screen";

/** Screen 8. The last screen shares the viewport with the site footer. */
export function CloseScreen(): ReactElement {
  return (
    <Screen labelledBy="close-heading" fit="last">
      <div className="flex flex-col items-center text-center">
        <h2 id="close-heading" className={HEADLINE_XL}>
          Make logic move.
        </h2>
        <ButtonLink
          href="/play/loading-gate"
          variant="primary"
          size="lg"
          className="mt-[clamp(1.25rem,4svh,2.5rem)]"
        >
          Run the machine
        </ButtonLink>
      </div>
    </Screen>
  );
}
