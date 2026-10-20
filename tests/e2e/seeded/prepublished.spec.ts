import { bytesToHex, getAddress, hexToBytes } from "viem";
import {
  decodeNetlist,
  encodeNetlist,
} from "../../../packages/tapeout/src/index";
import {
  E2E_ADDER_PARENT,
  E2E_PRESS_PARENT,
  E2E_PROCESSOR,
} from "../e2e-seeds";
import { causeSentence, expect, test } from "../fixtures";

/*
 * A guest, with no wallet, runs a mission's machine from the parent the GateQuest team
 * prepublished, in the seeded build. The parent is read back from the fake chain and checked
 * against the pin before it moves anything, and the cross-author label is earned only by REF
 * children whose pinned authors differ from the parent's.
 */

const GATEQUEST_CPU = getAddress(E2E_PROCESSOR.cpu);

function isParentRead(cpu: string, id: bigint, wanted: bigint): boolean {
  return getAddress(cpu) === GATEQUEST_CPU && id === wanted;
}

test.describe("the prepublished demo composition", () => {
  test.use({ reducedMotion: "reduce" });

  test("runs the press for a guest once X Layer's copy of the parent matches the pin and its modules come from other authors", async ({
    page,
    chain,
  }) => {
    await page.goto("/play/press");
    const panel = page.getByRole("region", {
      name: "Prepublished demo composition",
    });
    await expect(panel).toContainText(
      "Circuit #1 on GateQuest's processor reuses AND #1 on GateSmith through REF.",
    );
    await expect(
      panel.locator(`[data-hex="${E2E_PRESS_PARENT.author}"]`),
    ).toBeVisible();
    expect(chain.journal).toEqual([]);

    await panel.getByRole("button", { name: "Run on X Layer" }).click();

    await test.step("its netlist and its REF child are read back before it runs", async () => {
      await expect(panel).toContainText(
        "X Layer's copy reuses modules that other authors taped out:",
      );
      await expect(
        panel.locator(`[data-hex="${E2E_PRESS_PARENT.refs[0]?.author}"]`),
      ).toBeVisible();
      const reads = chain.journal.map(({ request: { call } }) => call);
      expect(
        reads.some(
          (call) =>
            call.kind === "netlist" && isParentRead(call.cpu, call.id, 1n),
        ),
      ).toBe(true);
      expect(
        reads.some(
          (call) =>
            call.kind === "netlist" &&
            getAddress(call.cpu) ===
              getAddress(E2E_PRESS_PARENT.refs[0]?.cpu ?? "0x") &&
            call.id === 1n,
        ),
      ).toBe(true);
    });

    await test.step("the machine runs on it under the parent label and follows X Layer's answers", async () => {
      await expect(
        page.locator('[data-source="CHAIN_PARENT_REF_VERIFIED"]').first(),
      ).toBeVisible();
      await expect(causeSentence(page)).toHaveText(
        /^Guard closed=0 · Left button=0 · Right button=0 → prepublished demo composition #1 on GateQuest returned 0 at block [\d,]+ → press holds$/,
      );
      const machine = page.getByRole("region", { name: "Stamping press" });
      for (const name of ["Guard closed", "Left button", "Right button"]) {
        await machine.getByRole("switch", { name }).click();
      }
      await expect(causeSentence(page)).toHaveText(
        /^Guard closed=1 · Left button=1 · Right button=1 → prepublished demo composition #1 on GateQuest returned 1 at block [\d,]+ → press stamps$/,
      );
      expect(
        chain
          .evals()
          .filter(({ cpu, id }) => isParentRead(cpu, id, 1n))
          .map(({ inputs }) => inputs),
      ).toContain("0x07");
    });

    await test.step("Back to your draft hands the machine back to the board", async () => {
      await page.getByRole("button", { name: "Back to your draft" }).click();
      await expect(
        page.locator('[data-source="CHAIN_PARENT_REF_VERIFIED"]'),
      ).toHaveCount(0);
      await expect(causeSentence(page)).toContainText("(local preview)");
    });
  });

  test("runs the two-author half adder, whose sum and carry come from two other authors' modules", async ({
    page,
  }) => {
    // #given the half adder's parent, whose two modules' pinned authors are not its own
    await page.goto("/play/half-adder");
    const panel = page.getByRole("region", {
      name: "Prepublished demo composition",
    });
    await expect(panel).toContainText(
      "Circuit #2 on GateQuest's processor reuses XOR #1 on OnlyTestXLayer and AND #1 on GateSmith through REF.",
    );
    expect(E2E_ADDER_PARENT.refs.map(({ author }) => author)).not.toContain(
      E2E_ADDER_PARENT.author,
    );
    // #when
    await panel.getByRole("button", { name: "Run on X Layer" }).click();
    // #then
    await expect(panel).toContainText(
      "X Layer's copy reuses modules that other authors taped out:",
    );
    const board = page.getByRole("region", { name: "Signal board" });
    await board.getByRole("switch", { name: "A" }).click();
    await board.getByRole("switch", { name: "B" }).click();
    await expect(causeSentence(page)).toHaveText(
      /^A=1 · B=1 → prepublished demo composition #2 on GateQuest returned Sum=0 · Carry=1 at block [\d,]+ → sum lamp off, carry lamp on$/,
    );
  });

  test("is called a parent on X Layer on its own module page too, by the same pinned authors", async ({
    page,
  }) => {
    // #when
    await page.goto(`/m/${GATEQUEST_CPU}/${E2E_PRESS_PARENT.circuitId}`);
    // #then
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: `Prepublished demo composition #${E2E_PRESS_PARENT.circuitId}`,
      }),
    ).toBeVisible();
    await expect(page.getByText("All 8 rows agree.")).toBeVisible();
    await expect(
      page.locator('[data-source="CHAIN_PARENT_REF_VERIFIED"]').first(),
    ).toBeVisible();
  });

  test.describe("when a parent also REFs a circuit by its own author", () => {
    const pinned = decodeNetlist(
      hexToBytes(E2E_PRESS_PARENT.netlist),
      E2E_PRESS_PARENT.nIn,
    );
    const [andRef] = pinned;
    // AND #1 on GateSmith, by another author, then the seeded half adder, by the parent's own.
    const mixed =
      andRef?.op === "REF"
        ? encodeNetlist([
            andRef,
            {
              op: "REF",
              cpu: GATEQUEST_CPU,
              id: BigInt(E2E_ADDER_PARENT.circuitId),
              nIns: 2,
              nOuts: 2,
              ins: [5, 4],
            },
          ])
        : new Uint8Array();
    test.use({
      chainOptions: {
        circuits: [
          {
            cpu: GATEQUEST_CPU,
            id: 1n,
            nIn: 3,
            nOut: 1,
            gateCount: 0,
            netlist: bytesToHex(mixed),
            owner: E2E_PRESS_PARENT.author,
          },
        ],
      },
    });

    test("its module page makes no cross-author claim, by the workshop's rule", async ({
      page,
    }) => {
      // #given both children's authors are pinned, and one of them is the parent's
      expect(E2E_ADDER_PARENT.author).toBe(E2E_PRESS_PARENT.author);
      // #when
      await page.goto(`/m/${GATEQUEST_CPU}/1`);
      // #then
      await expect(page.locator("[data-source]").first()).toHaveAttribute(
        "data-source",
        "CHAIN_REFERENCE",
      );
      await expect(
        page.locator('[data-source="CHAIN_PARENT_REF_VERIFIED"]'),
      ).toHaveCount(0);
    });
  });

  test.describe("when X Layer returns another netlist than the pinned one", () => {
    const pinned = decodeNetlist(
      hexToBytes(E2E_PRESS_PARENT.netlist),
      E2E_PRESS_PARENT.nIn,
    );
    // The same two REFs with the right button and the first AND's output swapped.
    const tampered = pinned.map((element) =>
      element.op === "REF" && element.ins[0] === 5
        ? { ...element, ins: [4, 5] }
        : element,
    );
    test.use({
      chainOptions: {
        circuits: [
          {
            cpu: GATEQUEST_CPU,
            id: 1n,
            nIn: 3,
            nOut: 1,
            gateCount: 4,
            netlist: bytesToHex(encodeNetlist(tampered)),
            owner: E2E_PRESS_PARENT.author,
          },
        ],
      },
    });

    test("refuses to run it and keeps the machine on the draft", async ({
      page,
      chain,
    }) => {
      // #given
      await page.goto("/play/press");
      const panel = page.getByRole("region", {
        name: "Prepublished demo composition",
      });
      // #when
      await panel.getByRole("button", { name: "Run on X Layer" }).click();
      // #then
      await expect(panel).toContainText(
        "This parent doesn't match what GateQuest checked",
      );
      await expect(panel).toContainText(
        "X Layer returned a netlist for circuit #1 that differs from the one GateQuest pinned.",
      );
      await expect(page.locator('[data-origin="chain"]')).toHaveCount(0);
      expect(chain.evals()).toEqual([]);
    });
  });
});
