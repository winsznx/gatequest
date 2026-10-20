import {
  CURATED_MODULES,
  type CuratedModule,
  MACHINES,
  type MachineDefinition,
  MISSIONS,
  type Mission,
} from "@gatequest/content";
import type { Signal } from "@gatequest/logic";
import {
  type Address,
  type Bit,
  bitsToIndex,
  type ChainEvaluation,
  type CircuitRef,
  indexToBits,
} from "@gatequest/tapeout";
import { getAddress, isAddress } from "viem";
import { sameBits } from "./bits";
import type { ChainRead, MachineState } from "./machine-state";

/**
 * A machine driven by one published module in its logic bay. The local result is looked up
 * in the module's truth table, which this browser holds (pinned for curated modules, worked
 * out from the netlist for a linked circuit); the X Layer result is the read the caller made
 * for the inputs on screen. Nothing here reads the chain or keeps state.
 */

/** A published module ready to plug into a machine: its X Layer identity and the truth table this browser holds. */
export interface MachineModule {
  cpu: Address;
  /** Decimal string, as in ModuleBinding.circuitId. */
  circuitId: string;
  nIn: number;
  nOut: number;
  /** truthTable[packedInput] = output bits, LSB-first (TAP-02 §5). */
  truthTable: readonly (readonly Bit[])[];
  /** What the strip and the X Layer readout call it: "AND #1 on GateSmith". */
  label: string;
}

export interface ModuleShape {
  nIn: number;
  nOut: number;
  nState: number;
}

export function moduleRef(
  module: Pick<MachineModule, "cpu" | "circuitId">,
): CircuitRef {
  return { cpu: module.cpu, id: BigInt(module.circuitId) };
}

/** "AND #1 on GateSmith": the function, the circuit id and the processor it lives on. */
export function curatedModuleLabel(
  module: Pick<CuratedModule, "label" | "circuitId" | "cpuName">,
): string {
  return `${module.label} #${module.circuitId} on ${module.cpuName}`;
}

export function curatedMachineModule(module: CuratedModule): MachineModule {
  return {
    cpu: module.cpu,
    circuitId: module.circuitId,
    nIn: module.nIn,
    nOut: module.nOut,
    truthTable: module.truthTable,
    label: curatedModuleLabel(module),
  };
}

/**
 * A module plugs in when its pins match the machine's one for one. It must also keep no
 * state, because eval only answers for stateless circuits.
 */
export function fitsMachine(
  machine: MachineDefinition,
  shape: ModuleShape,
): boolean {
  return (
    shape.nIn === machine.inputs.length &&
    shape.nOut === machine.outputs.length &&
    shape.nState === 0
  );
}

export interface ModuleMachineInput {
  machine: MachineDefinition;
  /** Switch positions in input pin order. */
  inputs: readonly Bit[];
  /** The module in the logic bay, or null when the bay is empty. */
  module: MachineModule | null;
  /** The X Layer read for the installed module. Ignored while the bay is empty. */
  read: ChainRead;
}

function lookUp(
  module: MachineModule,
  bits: readonly Bit[],
  nOut: number,
): Signal[] {
  const row = module.truthTable[bitsToIndex(bits)];
  return Array.from({ length: nOut }, (_, i) => row?.[i] ?? null);
}

/**
 * An empty bay computes nothing, so every output floats and the local draft drives the
 * machine. Once a module is installed its cached table gives the local preview and its
 * X Layer answer, when there is one for these inputs, moves the actuators.
 */
export function moduleMachineState({
  machine,
  inputs,
  module,
  read,
}: ModuleMachineInput): MachineState {
  const bits = machine.inputs.map((_, i): Bit => inputs[i] ?? 0);
  return {
    inputs: machine.inputs.map((port, i) => ({
      name: port.name,
      label: port.label,
      bit: bits[i] ?? 0,
    })),
    outputs: machine.outputs.map((port) => ({
      name: port.name,
      label: port.label,
      phrases: { ...port.phrases },
    })),
    local:
      module === null
        ? { source: "LOCAL_DRAFT", outputs: machine.outputs.map(() => null) }
        : {
            source: "LOCAL_REF_PREVIEW",
            outputs: lookUp(module, bits, machine.outputs.length),
          },
    chain:
      module === null
        ? null
        : {
            source: "CHAIN_REFERENCE",
            target: { ...moduleRef(module), label: module.label },
            read,
          },
    driver: module === null ? "local" : "chain",
  };
}

/** Every input row of an nIn-input circuit, in packed order: row i packs to i. */
export function allInputRows(nIn: number): Bit[][] {
  return Array.from({ length: 2 ** nIn }, (_, index) =>
    indexToBits(index, nIn),
  );
}

/**
 * The X Layer answer for these inputs out of a table read, or idle when it holds no such
 * row. `elapsedMs` is the table read's time from request to answer.
 */
export function tableRowRead(
  rows: readonly ChainEvaluation[],
  inputs: readonly Bit[],
  elapsedMs?: number,
): ChainRead {
  const row = rows.find((evaluation) => sameBits(evaluation.inputs, inputs));
  if (!row) return { status: "idle" };
  return {
    status: "done",
    inputs: [...row.inputs],
    evaluation: row,
    ...(elapsedMs === undefined ? {} : { elapsedMs }),
  };
}

/** Packed inputs of the rows where X Layer's answer differs from the table this browser holds. */
export function rowsDiffering(
  rows: readonly ChainEvaluation[],
  table: readonly (readonly Bit[])[],
): number[] {
  return rows
    .filter(
      (row) => !sameBits(row.outputs, table[bitsToIndex(row.inputs)] ?? []),
    )
    .map((row) => bitsToIndex(row.inputs))
    .toSorted((a, b) => a - b);
}

/** Where a one-output module's truth table departs from a mission's expected rows. */
export interface MissionFit {
  /** Packed input rows where the module outputs 1 and the mission expects 0. */
  extraOn: number[];
  /** Packed input rows where the module outputs 0 and the mission expects 1. */
  missingOn: number[];
}

export function missionFit(
  table: readonly (readonly Bit[])[],
  expected: readonly (readonly Bit[])[],
): MissionFit {
  const extraOn: number[] = [];
  const missingOn: number[] = [];
  expected.forEach((row, index) => {
    const wanted = row[0];
    const got = table[index]?.[0];
    if (wanted === undefined || got === undefined || wanted === got) return;
    if (got === 1) extraOn.push(index);
    else missingOn.push(index);
  });
  return { extraOn, missingOn };
}

function missionById(id: Mission["id"]): Mission {
  const mission = MISSIONS.find((candidate) => candidate.id === id);
  if (mission === undefined) {
    throw new Error(`@gatequest/content has no "${id}" mission.`);
  }
  return mission;
}

const LOADING_GATE_EXPECTED = missionById("loading-gate").expected;
const [SENSOR_A = "Sensor A", SENSOR_B = "Sensor B"] = MACHINES[
  "loading-gate"
].inputs.map((input) => input.label);

interface Subject {
  text: string;
  plural: boolean;
}

/** Who sees a parcel in these rows of the loading gate. Row 1 is Sensor A alone, row 2 Sensor B alone. */
function sensorSubjects(rows: readonly number[]): Subject[] {
  const has = (row: number): boolean => rows.includes(row);
  const subjects: Subject[] = [];
  if (has(0)) subjects.push({ text: "no sensor", plural: false });
  if (has(1) && has(2))
    subjects.push({ text: "only one sensor", plural: false });
  else if (has(1)) subjects.push({ text: `only ${SENSOR_A}`, plural: false });
  else if (has(2)) subjects.push({ text: `only ${SENSOR_B}`, plural: false });
  if (has(3)) subjects.push({ text: "both sensors", plural: true });
  return subjects;
}

/** "only one sensor sees a parcel"; the verb agrees with the subject nearest to it. */
function sensorClause(subjects: Subject[], verb: "sees" | "does"): string {
  const last = subjects.at(-1);
  const agreed = last?.plural ? (verb === "sees" ? "see" : "do") : verb;
  const object = verb === "sees" ? " a parcel" : "";
  return `${subjects.map((subject) => subject.text).join(" or ")} ${agreed}${object}`;
}

export interface GateFit {
  /** The module's rows equal the loading gate mission's expected rows. */
  matches: boolean;
  /** How the module drives the gate, in the words of the scene. */
  sentence: string;
}

/**
 * Says how a two-input module drives the loading gate compared with the mission's rule
 * (open only when both sensors read 1), using nothing but its truth table rows.
 */
export function loadingGateFit(table: readonly (readonly Bit[])[]): GateFit {
  const { extraOn, missingOn } = missionFit(table, LOADING_GATE_EXPECTED);
  const opens = sensorSubjects(extraOn);
  const shut = sensorSubjects(missingOn);
  if (opens.length === 0 && shut.length === 0) {
    return {
      matches: true,
      sentence:
        "This module opens the gate only when both sensors see a parcel, as the loading gate needs.",
    };
  }
  if (shut.length === 0) {
    return {
      matches: false,
      sentence: `This module also opens the gate when ${sensorClause(opens, "sees")}.`,
    };
  }
  if (opens.length === 0) {
    return {
      matches: false,
      sentence: `This module keeps the gate shut when ${sensorClause(shut, "sees")}.`,
    };
  }
  return {
    matches: false,
    sentence: `This module opens the gate when ${sensorClause(opens, "sees")}, and keeps it shut when ${sensorClause(shut, "does")}.`,
  };
}

/** What a home page link asks the logic bay to start with. */
export type ModuleLink =
  | { kind: "none" }
  | { kind: "curated"; key: string }
  | { kind: "circuit"; cpu: Address; circuitId: string }
  | { kind: "invalid"; message: string };

const DIGITS = /^\d+$/;
/** eval and circuitInfo take a uint256 id; nothing larger can even be asked for. */
const MAX_CIRCUIT_ID = 2n ** 256n - 1n;
const MAX_ECHOED_CHARS = 40;

function echo(text: string): string {
  return text.length > MAX_ECHOED_CHARS
    ? `${text.slice(0, MAX_ECHOED_CHARS)}…`
    : text;
}

function circuitLink(cpu: string, id: string): ModuleLink {
  const valid =
    isAddress(cpu) &&
    DIGITS.test(id) &&
    BigInt(id) >= 1n &&
    BigInt(id) <= MAX_CIRCUIT_ID;
  if (!valid) {
    return {
      kind: "invalid",
      message:
        "This link names a circuit, but its processor address or circuit id is not valid.",
    };
  }
  const address = getAddress(cpu);
  const circuitId = BigInt(id).toString();
  const curated = CURATED_MODULES.find(
    (module) =>
      module.cpu.toLowerCase() === address.toLowerCase() &&
      module.circuitId === circuitId,
  );
  return curated
    ? { kind: "curated", key: curated.key }
    : { kind: "circuit", cpu: address, circuitId };
}

/**
 * Reads ?module=<curated key>, or ?cpu=<processor>&id=<circuit id>, which wins when both are
 * present. A circuit that is in the curated registry is treated as that curated module.
 */
export function parseModuleLink(
  param: (name: string) => string | null,
): ModuleLink {
  const cpu = param("cpu");
  const id = param("id");
  if (cpu !== null || id !== null) {
    return circuitLink(cpu?.trim() ?? "", id?.trim() ?? "");
  }
  const key = param("module")?.trim() ?? "";
  if (key === "") return { kind: "none" };
  if (CURATED_MODULES.some((module) => module.key === key)) {
    return { kind: "curated", key };
  }
  return {
    kind: "invalid",
    message: `GateQuest has no curated module called "${echo(key)}".`,
  };
}

/** Identity of a link, so a different link starts the bench afresh. */
export function moduleLinkKey(link: ModuleLink): string {
  switch (link.kind) {
    case "none":
      return "none";
    case "curated":
      return `module:${link.key}`;
    case "circuit":
      return `circuit:${link.cpu.toLowerCase()}#${link.circuitId}`;
    case "invalid":
      return `invalid:${link.message}`;
  }
}
