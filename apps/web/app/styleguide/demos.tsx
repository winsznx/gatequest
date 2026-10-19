"use client";

import { type ReactElement, useEffect, useRef, useState } from "react";
import { SensorSwitch } from "@/components/machine/control-rail";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Switch, type SwitchSize } from "@/components/ui/switch";

export function SwitchDemo({
  size = "md",
  hideLabel = false,
}: {
  size?: SwitchSize;
  hideLabel?: boolean;
}): ReactElement {
  const [sensorA, setSensorA] = useState(true);
  const [sensorB, setSensorB] = useState(false);
  return (
    <>
      <Switch
        label="Sensor A"
        size={size}
        hideLabel={hideLabel}
        checked={sensorA}
        onCheckedChange={setSensorA}
      />
      <Switch
        label="Sensor B"
        size={size}
        hideLabel={hideLabel}
        checked={sensorB}
        onCheckedChange={setSensorB}
      />
    </>
  );
}

/** The compact toggle a scene's control rail uses, where posts sit too close for Switch. */
export function RailSwitchDemo(): ReactElement {
  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(false);
  return (
    <>
      <SensorSwitch
        label="Left button"
        on={left}
        onToggle={() => setLeft(!left)}
      />
      <SensorSwitch
        label="Right button"
        on={right}
        onToggle={() => setRight(!right)}
      />
    </>
  );
}

const EXAMPLE_RUN_MS = 1500;

/** Shows the loading state on demand. It runs nothing and reads nothing. */
export function LoadingButtonDemo(): ReactElement {
  const [phase, setPhase] = useState<"idle" | "running" | "finished">("idle");
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function runExample(): void {
    setPhase("running");
    timer.current = window.setTimeout(
      () => setPhase("finished"),
      EXAMPLE_RUN_MS,
    );
  }

  return (
    <>
      <Button
        variant="primary"
        loading={phase === "running"}
        loadingLabel="Running example"
        onClick={runExample}
      >
        Run example
      </Button>
      <output aria-live="polite" className="text-meta text-graphite">
        {phase === "finished" ? "Example finished" : ""}
      </output>
    </>
  );
}

export function DismissibleNoticeDemo(): ReactElement {
  const [visible, setVisible] = useState(true);
  if (!visible) {
    return (
      <Button size="sm" onClick={() => setVisible(true)}>
        Show the notice again
      </Button>
    );
  }
  return (
    <Notice
      tone="fault"
      title="This pin already has an input."
      onDismiss={() => setVisible(false)}
    >
      Remove that wire first, then connect again.
    </Notice>
  );
}
