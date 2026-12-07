import {
  checkMission,
  compileSequential,
  verifySequential,
} from "@gatequest/logic";
import { type Bit, beat, decodeNetlist, indexToBits } from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import { hexToBytes } from "./hex";
import { MISSIONS } from "./missions";
import type { Mission } from "./types";

function beaconMission(): Mission {
  const found = MISSIONS.find((mission) => mission.id === "beacon");
  if (found?.memory == null)
    throw new Error("the beacon mission has no memory");
  return found;
}

/** step(state, inputs) of the reference, as TAP-02 beats of its pinned netlist. */
function referenceBeat(state: Bit[], inputs: Bit[]): string {
  const { memory } = beaconMission();
  if (memory === null) throw new Error("no memory");
  const reference = memory.reference;
  const netlist = {
    nIn: reference.nIn,
    nOut: reference.nOut,
    elements: decodeNetlist(hexToBytes(reference.netlist), reference.nIn),
  };
  const result = beat(netlist, state, inputs, () => undefined);
  return `${result.newState.join("")}/${result.outputs.join("")}`;
}

describe("beacon mission", () => {
  it("passes its own worked solution", () => {
    // #given
    const mission = beaconMission();

    // #when
    const check = checkMission(mission.solution, mission.expected);

    // #then
    expect(check.passed).toBe(true);
  });

  it("compiles the solution to a LATCH circuit equal to its board on every row", () => {
    // #given
    const mission = beaconMission();
    const compiled = compileSequential(mission.solution, { stateBits: 1 });
    if (!compiled.ok) throw new Error("did not compile");

    // #when
    const verified = verifySequential(mission.solution, compiled, {
      stateBits: 1,
    });

    // #then
    expect(verified).toEqual({ equivalent: true, mismatchedRows: [] });
  });

  it("compiles to a circuit whose beats match the published reference on every row", () => {
    // #given
    const mission = beaconMission();
    const compiled = compileSequential(mission.solution, { stateBits: 1 });
    if (!compiled.ok) throw new Error("did not compile");
    const rows = Array.from({ length: 8 }, (_, index) => ({
      state: indexToBits(index % 2, 1),
      inputs: indexToBits(Math.floor(index / 2), 2),
    }));

    // #when
    const ours = rows.map(({ state, inputs }) => {
      const result = beat(compiled.netlist, state, inputs, () => undefined);
      return `${result.newState.join("")}/${result.outputs.join("")}`;
    });

    // #then
    expect(ours).toEqual(
      rows.map(({ state, inputs }) => referenceBeat(state, inputs)),
    );
  });

  it("keeps the mission table equal to the reference's next state", () => {
    // #given
    const mission = beaconMission();

    // #when
    const fromReference = mission.expected.map((_, index) => {
      const [alarm = 0, keep = 0, now = 0] = indexToBits(index, 3);
      return [Number(referenceBeat([now], [alarm, keep]).split("/")[0])];
    });

    // #then
    expect(fromReference).toEqual(mission.expected);
  });

  it("refuses a board with no room for the stored bit", () => {
    // #given
    const mission = beaconMission();

    // #when
    const compiled = compileSequential(mission.solution, { stateBits: 2 });

    // #then
    expect(compiled.ok).toBe(false);
  });

  it("reports the rows where a wrong board's beats disagree with it", () => {
    // #given an unfinished board whose next-state pin floats
    const mission = beaconMission();
    const compiled = compileSequential(mission.solution, { stateBits: 1 });
    if (!compiled.ok) throw new Error("did not compile");

    // #when
    const verified = verifySequential(mission.starter, compiled, {
      stateBits: 1,
    });

    // #then
    expect(verified.mismatchedRows).toHaveLength(8);
  });
});
