import type { ReactElement } from "react";

export function HomeIntro(): ReactElement {
  return (
    <div>
      <h1 className="text-h1 text-ink md:text-h1-lg">Make logic move.</h1>
      <p className="mt-2 max-w-[46ch] text-graphite md:mt-3">
        Flip the sensors, then plug a circuit someone else published on
        X&nbsp;Layer into the logic bay.
      </p>
    </div>
  );
}
