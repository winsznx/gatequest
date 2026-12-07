import type {
  CuratedModule,
  SeededComposition,
  SeedHost,
} from "@gatequest/content";
import {
  type Address,
  type Bit,
  type CircuitClosure,
  type CircuitResolver,
  encodeNetlist,
  truthTable,
} from "@gatequest/tapeout";
import { bytesToHex } from "viem";
import { type AuthorVerdict, authorVerdict } from "./author-verdict";
import { joinWords } from "./hints";

export type { AuthorVerdict } from "./author-verdict";

/*
 * Before a guest's machine runs on a parent the GateQuest team prepublished, the parent is read
 * back from X Layer and checked against what was pinned: the same netlist, on the seed host
 * (GateQuest's own processor, or CPU #0 while there is none), with REF records to exactly the curated modules the mission hands out. Only then does
 * it drive the machine, and only a parent whose REF children were all taped out by someone else
 * than its own author gets the cross-author label.
 */

export type SeedVerdict =
  | {
      ok: true;
      authors: AuthorVerdict;
      /** The parent's outputs per packed input, worked out in this browser from the netlist X Layer returned. */
      table: Bit[][];
      /** The curated modules the parent REFs, in order of first use. */
      children: CuratedModule[];
    }
  | { ok: false; problems: string[] };

export interface SeedCheckInput {
  seed: SeededComposition;
  /** The processor GateQuest seeds on: SEED_HOST from @gatequest/content. */
  host: SeedHost;
  /** The machine the parent should drive. */
  machine: { nIn: number; nOut: number };
  /** The parent and everything it REFs, as the reader loaded it from X Layer. */
  closure: CircuitClosure;
  curatedAt: (cpu: Address, id: bigint) => CuratedModule | undefined;
  /** Resolves curated modules from their pinned netlists, for the local preview. */
  resolveCurated: CircuitResolver;
}

function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function pins(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function refName(cpu: string, id: bigint | string): string {
  return `#${id} on ${cpu.slice(0, 6)}…${cpu.slice(-4)}`;
}

/** The distinct (cpu, id) the netlist REFs, in order of first use. */
function distinctRefs(closure: CircuitClosure): { cpu: Address; id: bigint }[] {
  const seen = new Map<string, { cpu: Address; id: bigint }>();
  for (const element of closure.root.elements) {
    if (element.op !== "REF") continue;
    const key = `${element.cpu.toLowerCase()}#${element.id}`;
    if (!seen.has(key)) seen.set(key, { cpu: element.cpu, id: element.id });
  }
  return [...seen.values()];
}

export function checkSeededParent({
  seed,
  host,
  machine,
  closure,
  curatedAt,
  resolveCurated,
}: SeedCheckInput): SeedVerdict {
  const problems: string[] = [];
  const { root } = closure;

  if (!sameAddress(seed.cpu, host.cpu)) {
    problems.push(
      `The parent is not on ${host.name}, the processor GateQuest seeds on.`,
    );
  }
  if (bytesToHex(encodeNetlist(root.elements)) !== seed.netlist.toLowerCase()) {
    problems.push(
      `X Layer returned a netlist for circuit #${seed.circuitId} that differs from the one GateQuest pinned.`,
    );
  }
  if (root.nIn !== machine.nIn || root.nOut !== machine.nOut) {
    problems.push(
      `It has ${pins(root.nIn, "input")} and ${pins(root.nOut, "output")}, but this machine has ${pins(machine.nIn, "input")} and ${pins(machine.nOut, "output")}.`,
    );
  }
  if (root.nState > 0) {
    problems.push("It keeps state, so eval on X Layer can't run it.");
  }

  const read = distinctRefs(closure);
  const expected = seed.refs.map((ref) => ({
    cpu: ref.cpu,
    id: BigInt(ref.circuitId),
  }));
  const sameChildren =
    read.length === expected.length &&
    read.every((ref) =>
      expected.some(
        (other) => sameAddress(other.cpu, ref.cpu) && other.id === ref.id,
      ),
    );
  if (!sameChildren) {
    problems.push(
      `Its REF records point at ${read.length === 0 ? "no circuits" : joinWords(read.map((ref) => refName(ref.cpu, ref.id)))}, not at the modules this mission hands out.`,
    );
  }

  const children: CuratedModule[] = [];
  for (const ref of read) {
    const module = curatedAt(ref.cpu, ref.id);
    if (module === undefined) {
      problems.push(
        `${refName(ref.cpu, ref.id)} is not one of GateQuest's curated modules.`,
      );
    } else {
      children.push(module);
    }
    if (closure.resolve(ref) === undefined) {
      problems.push(
        `${refName(ref.cpu, ref.id)} could not be read from X Layer.`,
      );
    }
  }

  let table: Bit[][] = [];
  if (problems.length === 0) {
    try {
      table = truthTable(root, resolveCurated);
    } catch (error) {
      problems.push(
        `GateQuest couldn't work out its outputs in this browser: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (problems.length > 0) return { ok: false, problems };

  const verdict: AuthorVerdict = authorVerdict(
    seed.author,
    children.map((module) => module.author?.address ?? null),
  );
  return { ok: true, authors: verdict, table, children };
}
