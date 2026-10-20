"use client";

import type { Signal } from "@gatequest/logic";
import {
  type Address,
  type Bit,
  type ChainEvaluation,
  packBits,
} from "@gatequest/tapeout";
import { type ReactElement, useId, useState } from "react";
import { DiverterScene } from "@/components/machine/diverter-scene";
import { LoadingGateScene } from "@/components/machine/loading-gate-scene";
import { ModuleChip } from "@/components/machine/module-chip";
import { PressScene } from "@/components/machine/press-scene";
import type {
  BayContents,
  MachineSceneProps,
  ModuleChipData,
} from "@/components/machine/types";
import {
  type ChainRead,
  type ChainSource,
  type ChainTarget,
  type LocalSource,
  type MachinePort,
  type MachineState,
  narrate,
  type OutputPhrases,
} from "@/lib/machine-state";
import { ExampleBadge } from "../example-badge";
import { ThemePair } from "../theme-pair";

// Placeholder identities and numbers. Nothing on this page was read from X Layer.
const EXAMPLE_CPU: Address = "0x1111111111111111111111111111111111111111";
const EXAMPLE_OWNER: Address = "0x2222222222222222222222222222222222222222";
const EXAMPLE_BLOCK = 73_513_287n;
const EXAMPLE_LATENCY_MS = 412;

type LocalChoice = "follow" | "0" | "1" | "none";
type DriverChoice = "local" | "chain";
type ChainChoice = "none" | "idle" | "pending" | "match" | "mismatch" | "error";
type BayChoice = "empty" | "draft" | "module";

interface Controls {
  bits: Bit[];
  local: LocalChoice;
  driver: DriverChoice;
  chain: ChainChoice;
  bay: BayChoice;
  /** Date.now() when Pending was chosen. Set in the event handler, never during render. */
  pendingSince: number;
}

interface MachineExample {
  id: string;
  title: string;
  summary: string;
  Scene: (props: MachineSceneProps) => ReactElement;
  inputs: MachinePort[];
  output: MachinePort & { phrases: OutputPhrases };
  /** Example logic behind "Follow inputs". It only feeds this page's example states. */
  logic: (bits: Bit[]) => Bit;
  localSource: LocalSource;
  chainSource: ChainSource;
  target: ChainTarget;
  draftGates: number;
  chip: ModuleChipData;
  start: Controls;
}

const GATE: MachineExample = {
  id: "gate",
  title: "Loading gate",
  summary: "Mission 1. The door lifts when the circuit outputs 1.",
  Scene: LoadingGateScene,
  inputs: [
    { name: "sensorA", label: "Sensor A" },
    { name: "sensorB", label: "Sensor B" },
  ],
  output: {
    name: "gateOpen",
    label: "Gate",
    phrases: {
      on: "gate opens",
      off: "gate stays shut",
      floating: "gate has no signal",
    },
  },
  logic: ([a, b]) => (a === 1 && b === 1 ? 1 : 0),
  localSource: "LOCAL_DRAFT",
  chainSource: "CHAIN_REFERENCE",
  target: { cpu: EXAMPLE_CPU, id: 12n, label: "published AND module" },
  draftGates: 2,
  chip: {
    label: "AND",
    circuitId: "12",
    cpu: EXAMPLE_CPU,
    nIn: 2,
    nOut: 1,
    owner: EXAMPLE_OWNER,
  },
  start: {
    bits: [0, 0],
    local: "none",
    driver: "local",
    chain: "none",
    bay: "empty",
    pendingSince: 0,
  },
};

const DIVERTER: MachineExample = {
  id: "diverter",
  title: "Diverter",
  summary:
    "Mission 2, seen from above. The flap sends a parcel to the right lane when the circuit outputs 1.",
  Scene: DiverterScene,
  inputs: [
    { name: "sensorA", label: "Sensor A" },
    { name: "sensorB", label: "Sensor B" },
  ],
  output: {
    name: "divert",
    label: "Flap",
    phrases: {
      on: "parcel goes to the right lane",
      off: "parcel goes straight on",
      floating: "flap has no signal",
    },
  },
  logic: ([a, b]) => (a !== b ? 1 : 0),
  localSource: "LOCAL_DRAFT",
  chainSource: "CHAIN_REFERENCE",
  target: { cpu: EXAMPLE_CPU, id: 27n, label: "published XOR module" },
  draftGates: 4,
  chip: {
    label: "XOR",
    circuitId: "27",
    cpu: EXAMPLE_CPU,
    nIn: 2,
    nOut: 1,
    owner: EXAMPLE_OWNER,
  },
  start: {
    bits: [1, 0],
    local: "follow",
    driver: "local",
    chain: "none",
    bay: "draft",
    pendingSince: 0,
  },
};

const PRESS: MachineExample = {
  id: "press",
  title: "Stamping press",
  summary:
    "Machine 2. A parent circuit that uses an AND module twice through REF fires the press.",
  Scene: PressScene,
  inputs: [
    { name: "guard", label: "Guard closed" },
    { name: "left", label: "Left button" },
    { name: "right", label: "Right button" },
  ],
  output: {
    name: "fire",
    label: "Press",
    phrases: {
      on: "press fires",
      off: "press holds",
      floating: "press has no signal",
    },
  },
  logic: (bits) => (bits.every((bit) => bit === 1) ? 1 : 0),
  localSource: "LOCAL_REF_PREVIEW",
  chainSource: "CHAIN_PARENT_REF_VERIFIED",
  target: { cpu: EXAMPLE_CPU, id: 31n, label: "parent circuit #31" },
  draftGates: 4,
  chip: {
    label: "AND3",
    circuitId: "31",
    cpu: EXAMPLE_CPU,
    nIn: 3,
    nOut: 1,
    owner: EXAMPLE_OWNER,
  },
  start: {
    bits: [1, 1, 0],
    local: "follow",
    driver: "chain",
    chain: "match",
    bay: "module",
    pendingSince: 0,
  },
};

const MACHINES: readonly MachineExample[] = [GATE, DIVERTER, PRESS];

function exampleEvaluation(
  target: ChainTarget,
  inputs: Bit[],
  outputs: Bit[],
): ChainEvaluation {
  return {
    chainId: 196,
    cpu: target.cpu,
    id: target.id,
    inputs,
    packedInput: packBits(inputs),
    packedOutput: packBits(outputs),
    outputs,
    blockNumber: EXAMPLE_BLOCK,
    rpcUrl: "example",
    calldata: "0x",
    via: "multicall3",
    startedAt: 0,
    completedAt: EXAMPLE_LATENCY_MS,
    latencyMs: EXAMPLE_LATENCY_MS,
  };
}

/** The example read always belongs to the inputs on screen, so a state never goes stale. */
function exampleRead(
  machine: MachineExample,
  controls: Controls,
  expected: Bit,
): ChainRead {
  const inputs = controls.bits;
  switch (controls.chain) {
    case "pending":
      return { status: "pending", inputs, startedAt: controls.pendingSince };
    case "match":
      return {
        status: "done",
        inputs,
        evaluation: exampleEvaluation(machine.target, inputs, [expected]),
      };
    case "mismatch":
      return {
        status: "done",
        inputs,
        evaluation: exampleEvaluation(machine.target, inputs, [
          expected === 1 ? 0 : 1,
        ]),
      };
    case "error":
      return {
        status: "error",
        inputs,
        code: "RPC_TIMEOUT",
        message: "the X Layer RPC did not answer in time",
        retryable: true,
      };
    default:
      return { status: "idle" };
  }
}

function exampleState(
  machine: MachineExample,
  controls: Controls,
): MachineState {
  const followed = machine.logic(controls.bits);
  const local: Signal =
    controls.local === "follow"
      ? followed
      : controls.local === "none"
        ? null
        : controls.local === "1"
          ? 1
          : 0;
  return {
    inputs: machine.inputs.map((port, index) => ({
      ...port,
      bit: controls.bits[index] ?? 0,
    })),
    outputs: [machine.output],
    local: { source: machine.localSource, outputs: [local] },
    chain:
      controls.chain === "none"
        ? null
        : {
            source: machine.chainSource,
            target: machine.target,
            read: exampleRead(machine, controls, local ?? followed),
          },
    driver: controls.driver,
  };
}

function exampleBay(machine: MachineExample, choice: BayChoice): BayContents {
  if (choice === "draft")
    return { kind: "draft", nandCount: machine.draftGates, moduleCount: 0 };
  if (choice === "module") return { kind: "module", chip: machine.chip };
  return { kind: "empty" };
}

const NEXT_BAY: Record<BayChoice, BayChoice> = {
  empty: "draft",
  draft: "module",
  module: "empty",
};

function toggled(bits: Bit[], index: number): Bit[] {
  return bits.map((bit, i) => (i === index ? (bit === 1 ? 0 : 1) : bit));
}

interface Option<T extends string> {
  value: T;
  label: string;
}

interface SegmentedProps<T extends string> {
  legend: string;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
}

function Segmented<T extends string>({
  legend,
  value,
  options,
  onChange,
}: SegmentedProps<T>): ReactElement {
  const name = useId();
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-control text-ink">{legend}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((option) => (
          <label key={option.value} className="relative">
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="peer sr-only"
            />
            <span className="block min-h-9 cursor-pointer rounded-control border border-rule bg-paper px-3 py-2 text-control font-normal text-ink hover:border-graphite peer-checked:border-signal-hi-ink peer-checked:bg-tray peer-checked:shadow-[inset_0_0_0_1px_var(--signal-hi-ink)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-signal-hi-ink">
              {option.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const LOCAL_OPTIONS: readonly Option<LocalChoice>[] = [
  { value: "follow", label: "Follow inputs" },
  { value: "0", label: "0" },
  { value: "1", label: "1" },
  { value: "none", label: "No signal" },
];

const DRIVER_OPTIONS: readonly Option<DriverChoice>[] = [
  { value: "local", label: "Local result" },
  { value: "chain", label: "X Layer result" },
];

const CHAIN_OPTIONS: readonly Option<ChainChoice>[] = [
  { value: "none", label: "No chain data" },
  { value: "idle", label: "Idle" },
  { value: "pending", label: "Pending" },
  { value: "match", label: "Done, match" },
  { value: "mismatch", label: "Done, mismatch" },
  { value: "error", label: "Error" },
];

const BAY_OPTIONS: readonly Option<BayChoice>[] = [
  { value: "empty", label: "Empty" },
  { value: "draft", label: "Draft" },
  { value: "module", label: "Module" },
];

function MachineStudy({ machine }: { machine: MachineExample }): ReactElement {
  const [controls, setControls] = useState<Controls>(machine.start);
  const state = exampleState(machine, controls);
  const { Scene } = machine;
  const titleId = `${machine.id}-title`;

  function update(patch: Partial<Controls>): void {
    setControls((current) => ({ ...current, ...patch }));
  }

  function chooseChain(chain: ChainChoice): void {
    update(
      chain === "pending" ? { chain, pendingSince: Date.now() } : { chain },
    );
  }

  return (
    <section aria-labelledby={titleId} className="border-t border-rule pt-10">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id={titleId} className="text-h2 text-ink">
          {machine.title}
        </h2>
        <ExampleBadge />
      </div>
      <p className="mt-1 max-w-measure text-graphite">{machine.summary}</p>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <div className="min-w-0 space-y-3">
          <Scene
            state={state}
            onToggleInput={(index) =>
              setControls((current) => ({
                ...current,
                bits: toggled(current.bits, index),
              }))
            }
            bay={exampleBay(machine, controls.bay)}
            onBayActivate={() => update({ bay: NEXT_BAY[controls.bay] })}
          />
          <div className="rounded-control border border-dashed border-rule px-3 py-2.5">
            <p className="text-meta-sm font-medium text-graphite">
              Narration of this example state
            </p>
            <p className="mt-1 text-ink">{narrate(state)}</p>
          </div>
        </div>

        <div className="space-y-5 rounded-panel border border-rule bg-paper p-4 md:p-5">
          <Segmented
            legend="Local result"
            value={controls.local}
            options={LOCAL_OPTIONS}
            onChange={(local) => update({ local })}
          />
          <Segmented
            legend="Moves the machine"
            value={controls.driver}
            options={DRIVER_OPTIONS}
            onChange={(driver) => update({ driver })}
          />
          <Segmented
            legend="X Layer read"
            value={controls.chain}
            options={CHAIN_OPTIONS}
            onChange={chooseChain}
          />
          <Segmented
            legend="Logic bay"
            value={controls.bay}
            options={BAY_OPTIONS}
            onChange={(bay) => update({ bay })}
          />
          <p className="text-meta text-graphite">
            Inputs are the switches under the machine. Clicking the logic bay
            cycles its contents.
          </p>
        </div>
      </div>
    </section>
  );
}

function ThemeStudy(): ReactElement {
  const [bits, setBits] = useState<Bit[]>([1, 1]);
  const controls: Controls = {
    bits,
    local: "follow",
    driver: "chain",
    chain: "match",
    bay: "module",
    pendingSince: 0,
  };
  const state = exampleState(GATE, controls);

  return (
    <section
      aria-labelledby="themes-title"
      className="border-t border-rule pt-10"
    >
      <h2 id="themes-title" className="text-h2 text-ink">
        Light and dark
      </h2>
      <p className="mt-1 max-w-measure text-graphite">
        The loading gate with a module installed and an example X Layer result.
        Both copies share one state.
      </p>
      <div className="mt-6">
        <ThemePair>
          <LoadingGateScene
            state={state}
            onToggleInput={(index) =>
              setBits((current) => toggled(current, index))
            }
            bay={exampleBay(GATE, controls.bay)}
          />
        </ThemePair>
      </div>
    </section>
  );
}

const CHIP_EXAMPLES: readonly ModuleChipData[] = [
  GATE.chip,
  { ...DIVERTER.chip, owner: undefined, cpuName: "Example processor" },
  PRESS.chip,
  {
    label: "Half adder",
    circuitId: "1952",
    cpu: EXAMPLE_CPU,
    nIn: 2,
    nOut: 2,
  },
  { label: "Mux 4", circuitId: "6534", cpu: EXAMPLE_CPU, nIn: 6, nOut: 1 },
];

function ChipStudy(): ReactElement {
  const [installed, setInstalled] = useState<string | null>(
    GATE.chip.circuitId,
  );
  return (
    <section
      aria-labelledby="chips-title"
      className="border-t border-rule pt-10"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="chips-title" className="text-h2 text-ink">
          Module chips
        </h2>
        <ExampleBadge />
      </div>
      <p className="mt-1 max-w-measure text-graphite">
        Outputs on the top legs, inputs on the bottom legs. The processor and
        owner addresses are placeholders.
      </p>

      <div className="mt-6 space-y-8">
        <div>
          <h3 className="text-h3 text-ink">Medium</h3>
          <div className="mt-3 flex flex-wrap items-end gap-6">
            {CHIP_EXAMPLES.map((chip) => (
              <ModuleChip key={chip.circuitId} chip={chip} size="md" />
            ))}
          </div>
        </div>
        <div>
          <h3 className="text-h3 text-ink">Small</h3>
          <div className="mt-3 flex flex-wrap items-end gap-6">
            {CHIP_EXAMPLES.map((chip) => (
              <ModuleChip key={chip.circuitId} chip={chip} size="sm" />
            ))}
          </div>
        </div>
        <div>
          <h3 className="text-h3 text-ink">Tray of buttons</h3>
          <p className="mt-1 text-meta text-graphite">
            Pressed marks the installed chip.
          </p>
          <div className="mt-3 flex flex-wrap items-end gap-3 rounded-panel border border-rule bg-tray p-4">
            {CHIP_EXAMPLES.slice(0, 3).map((chip) => (
              <ModuleChip
                key={chip.circuitId}
                chip={chip}
                size="md"
                selected={installed === chip.circuitId}
                onClick={() =>
                  setInstalled((current) =>
                    current === chip.circuitId ? null : chip.circuitId,
                  )
                }
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

export function MachinesStyleguide(): ReactElement {
  return (
    <div className="page-width space-y-12 py-12 md:py-16">
      <header className="max-w-measure">
        <h1 className="text-h1 md:text-h1-lg">
          Example states for design review
        </h1>
        <p className="mt-4 text-graphite">
          Every machine scene and module chip, driven by controls instead of a
          circuit. Everything here is an example state: no value on this page
          was read from X Layer, and the addresses, block number and latency are
          placeholders.
        </p>
      </header>
      {MACHINES.map((machine) => (
        <MachineStudy key={machine.id} machine={machine} />
      ))}
      <ThemeStudy />
      <ChipStudy />
    </div>
  );
}
