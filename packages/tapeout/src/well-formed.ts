import { type RecordStop, scanRecords } from "./codec";
import {
  isPinCount,
  isSignalBelow,
  MAX_GATES,
  MAX_PINS,
  MAX_SIGNALS,
  MAX_STATE,
} from "./limits";
import { refLabel } from "./ref-key";
import { type FlatStats, flattenStats } from "./stats";
import type {
  CircuitResolver,
  Element,
  Netlist,
  NetlistIssue,
  RefElement,
} from "./types";

/** 2 constants + nIn inputs + every signal the elements produce (a REF produces nOuts). */
export function signalCount(netlist: Netlist): number {
  return netlist.elements.reduce(
    (count, element) => count + producedSignals(element),
    2 + netlist.nIn,
  );
}

/**
 * Checks TAP-02 §3 and returns every issue found; [] means well-formed.
 *
 * Issues come in the order the X Layer processor checks them, so issues[0] is the reason a
 * `tapeout` of this netlist would revert with. That order was measured with eth_call simulations
 * of `tapeout` on processor 0x839bdD6f…574e (2026-10-18): nOut = 0, then pin limits, then one pass
 * over the records (future signals and REF targets, in record order), then "too few signals for
 * outputs", then LATCH ranges (which need the total signal count). Size limits come after those,
 * as in TAP-02 and its reference implementation; their position could not be measured because
 * reaching them needs REF chains far larger than anything on chain. The 2^24-signal limit is not
 * checked by `tapeout`, so it comes last.
 *
 * Without a resolver, or when the resolver does not know a target, a REF is reported as
 * "REF: unresolved" rather than assumed valid. So is a REF whose target reaches a REF cycle: no
 * registered processor can store one (TAP-02 §3), so only a look-alike contract serves it.
 */
export function checkNetlist(
  netlist: Netlist,
  resolve?: CircuitResolver,
): NetlistIssue[] {
  const { nIn, nOut, elements } = netlist;
  const statsMemo = new Map<string, FlatStats>();
  const records = checkRecords(elements, nIn, resolve, statsMemo);
  const issues = [...pinIssues(nIn, nOut), ...records.issues];
  const total = records.nextSignal;

  const produced = total - 2 - nIn;
  if (nOut >= 1 && produced < nOut) {
    issues.push({
      code: "too few signals for outputs",
      message: `Outputs are the last ${nOut} signals produced by elements, but the elements produce only ${produced}.`,
    });
  }

  elements.forEach((element, index) => {
    if (element.op === "LATCH" && !isSignalBelow(element.d, total)) {
      issues.push({
        code: "LATCH d out of range",
        message: `Element ${index} (LATCH) samples signal ${element.d}, but the circuit only has signals 0 to ${total - 1}.`,
        element: index,
      });
    }
  });

  const stats = flattenStats(netlist, resolve, "skip", statsMemo);
  if (stats.nState > MAX_STATE || stats.gateCount > MAX_GATES) {
    issues.push({
      code: "size overflow",
      message: `The circuit flattens to ${stats.nState} state bits and ${stats.gateCount} gates; the limits are 2^24 state bits and 2^32 - 1 gates.`,
    });
  }

  if (total > MAX_SIGNALS) {
    issues.push({
      code: "too many signals",
      message: `The circuit has ${total} signals; TAP-02 allows at most 2^24.`,
    });
  }

  return issues;
}

/**
 * checkNetlist for the bytes `tapeout(netlist, nIn, nOut)` would receive, including bytes that do
 * not decode, so issues[0] is its revert reason before anyone pays the fee.
 *
 * X Layer's tapeout checks nOut and the pin limits, then reads each record field only once the
 * check before it has passed: NAND a, then b, and a REF's inputs one at a time (NetlistVM.analyze
 * in implementation 0x977f…29B2; confirmed with eth_call simulations of `tapeout` on processor
 * 0x839bdD6f…574e, 2026-10-18 and 2026-10-19). A record cut off after a field that already fails
 * therefore reverts on that field, and a future signal is reported before a bad opcode in a later
 * record. The pass stops at a bad opcode or a cut-off record, which tapeout cannot get past, so
 * the checks that need the total signal count (outputs, LATCH ranges, sizes) only run for bytes
 * that decode. For those the result is exactly checkNetlist's.
 */
export function checkNetlistBytes(
  bytes: Uint8Array,
  nIn: number,
  nOut: number,
  resolve?: CircuitResolver,
): NetlistIssue[] {
  const { elements, stop } = scanRecords(bytes);
  if (stop === undefined) return checkNetlist({ nIn, nOut, elements }, resolve);
  const records = checkRecords(elements, nIn, resolve, new Map());
  return [
    ...pinIssues(nIn, nOut),
    ...records.issues,
    stopIssue(stop, elements.length, records.nextSignal),
  ];
}

/** What `tapeout` checks before it reads any record: nOut = 0, then the pin limits. */
function pinIssues(nIn: number, nOut: number): NetlistIssue[] {
  const issues: NetlistIssue[] = [];
  if (!(nOut >= 1)) {
    issues.push({
      code: "no outputs",
      message: `A circuit needs at least one output; nOut is ${nOut}.`,
    });
  }
  const badPins = [
    isPinCount(nIn, 0) ? undefined : `nIn is ${nIn}`,
    nOut >= 1 && !isPinCount(nOut, 1) ? `nOut is ${nOut}` : undefined,
  ].filter((part) => part !== undefined);
  if (badPins.length > 0) {
    issues.push({
      code: "too many pins",
      message: `Too many pins: ${badPins.join(" and ")}; each may be at most ${MAX_PINS.toLocaleString("en-US")}.`,
    });
  }
  return issues;
}

/** The record pass: future signals and REF targets, in record order. */
function checkRecords(
  elements: readonly Element[],
  nIn: number,
  resolve: CircuitResolver | undefined,
  statsMemo: Map<string, FlatStats>,
): { issues: NetlistIssue[]; nextSignal: number } {
  const issues: NetlistIssue[] = [];
  let next = 2 + nIn;
  elements.forEach((element, index) => {
    const firstOut = next;
    if (element.op === "NAND") {
      const future = [element.a, element.b].find(
        (signal) => !isSignalBelow(signal, firstOut),
      );
      if (future !== undefined) {
        issues.push(futureSignal("NAND", index, future, firstOut));
      }
    } else if (element.op === "REF") {
      issues.push(...checkRef(element, index, firstOut, resolve, statsMemo));
    }
    next += producedSignals(element);
  });
  return { issues, nextSignal: next };
}

function checkRef(
  element: RefElement,
  index: number,
  firstOut: number,
  resolve: CircuitResolver | undefined,
  statsMemo: Map<string, FlatStats>,
): NetlistIssue[] {
  const issues: NetlistIssue[] = [];
  const ref = { cpu: element.cpu, id: element.id };
  const label = refLabel(ref);

  if (element.ins.length !== element.nIns) {
    issues.push({
      code: "REF: pin mismatch",
      message: `Element ${index} (REF) declares ${element.nIns} inputs but lists ${element.ins.length} input signals.`,
      element: index,
    });
  }
  const future = element.ins.find((signal) => !isSignalBelow(signal, firstOut));
  if (future !== undefined) {
    issues.push({
      code: "REF: future signal",
      message: `Element ${index} (REF) feeds signal ${future} to ${label}, but only signals 0 to ${firstOut - 1} exist before it.`,
      element: index,
    });
  }

  const target = resolve?.(ref);
  if (target === undefined) {
    issues.push({
      code: "REF: unresolved",
      message: resolve
        ? `Element ${index} (REF) points at ${label}, which is not a known circuit on a registered processor.`
        : `Element ${index} (REF) points at ${label}; it cannot be checked without loading that circuit.`,
      element: index,
    });
  } else if (target.nIn !== element.nIns || target.nOut !== element.nOuts) {
    issues.push({
      code: "REF: pin mismatch",
      message: `Element ${index} (REF) expects ${element.nIns} inputs and ${element.nOuts} outputs, but ${label} has ${target.nIn} and ${target.nOut}.`,
      element: index,
    });
  } else {
    const { nState, cyclic } = flattenStats(target, resolve, "skip", statsMemo);
    if (cyclic) {
      issues.push({
        code: "REF: unresolved",
        message: `Element ${index} (REF) points at ${label}, whose REFs loop back on themselves. No registered processor can store a REF loop, so that circuit is not on one.`,
        element: index,
      });
    } else if (nState > MAX_STATE) {
      issues.push({
        code: "size overflow",
        message: `Element ${index} (REF) points at ${label}, which keeps ${nState} state bits; the limit is 2^24.`,
        element: index,
      });
    }
  }
  return issues;
}

/**
 * The issue for the record a byte scan stopped in: a future signal read before the cut, which is
 * where tapeout stops reading, or else the bad opcode or the cut itself (a 0x32 panic on chain).
 */
function stopIssue(
  stop: RecordStop,
  index: number,
  firstOut: number,
): NetlistIssue {
  const future = stop.signals.find(
    (signal) => !isSignalBelow(signal, firstOut),
  );
  if (future !== undefined && (stop.op === "NAND" || stop.op === "REF")) {
    return futureSignal(stop.op, index, future, firstOut);
  }
  return {
    code: stop.error.code,
    message: `Element ${index} cannot be read: ${stop.error.message}.`,
    element: index,
    offset: stop.error.offset,
  };
}

function futureSignal(
  op: "NAND" | "REF",
  index: number,
  signal: number,
  firstOut: number,
): NetlistIssue {
  return {
    code: op === "NAND" ? "NAND: future signal" : "REF: future signal",
    message: `Element ${index} (${op}) reads signal ${signal}, but only signals 0 to ${firstOut - 1} exist before it.`,
    element: index,
  };
}

function producedSignals(element: Element): number {
  return element.op === "REF" ? element.nOuts : 1;
}
