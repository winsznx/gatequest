"use client";

import type { MachineId } from "@gatequest/content";
import type { ReactElement } from "react";
import { BeaconScene } from "@/components/machine/beacon-scene";
import { DiverterScene } from "@/components/machine/diverter-scene";
import { LoadingGateScene } from "@/components/machine/loading-gate-scene";
import { PressScene } from "@/components/machine/press-scene";
import { SignalBoardScene } from "@/components/machine/signal-board-scene";
import type { MachineSceneProps } from "@/components/machine/types";

const SCENES: Record<MachineId, (props: MachineSceneProps) => ReactElement> = {
  "loading-gate": LoadingGateScene,
  diverter: DiverterScene,
  press: PressScene,
  "signal-board": SignalBoardScene,
  "half-adder-board": SignalBoardScene,
  beacon: BeaconScene,
};

export interface WorkshopSceneProps extends MachineSceneProps {
  machine: MachineId;
}

/** The machine a workshop drives: a mission machine, or the signal board. */
export function WorkshopScene({
  machine,
  ...props
}: WorkshopSceneProps): ReactElement {
  const Scene = SCENES[machine];
  return <Scene {...props} />;
}
