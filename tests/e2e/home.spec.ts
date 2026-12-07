import { getModule } from "../../packages/content/src/index";
import type { Bit } from "../../packages/tapeout/src/index";
import type { FakeCircuit } from "./fake-chain";
import { causeSentence, causeStrip, expect, test } from "./fixtures";

const AND = "AND #1 on GateSmith";

test.describe("module bench", () => {
  test("installs a module by keyboard and follows X Layer's answer for each toggle", async ({
    page,
    chain,
  }) => {
    await page.goto("/bench");
    const strip = causeSentence(page);
    const machine = page.getByRole("region", { name: "Loading gate" });

    await test.step("the empty socket gives the gate no signal and reads nothing", async () => {
      await expect(
        machine.getByRole("button", { name: /^Logic bay: no logic installed/ }),
      ).toBeVisible();
      await expect(strip).toHaveText(
        "Sensor A=0 · Sensor B=0 → Circuit output ? → gate has no signal (local preview)",
      );
      expect(chain.evals()).toEqual([]);
    });

    const firstRead = chain.hold(({ call }) => call.kind === "aggregate");
    await test.step("Enter on the AND chip installs it and asks X Layer", async () => {
      await page
        .getByRole("button", { name: `Install ${AND}`, exact: true })
        .focus();
      await page.keyboard.press("Enter");
      await firstRead.arrived;
      await expect(
        machine.getByRole("button", {
          name: /^Logic bay: AND module #1 installed/,
        }),
      ).toBeVisible();
    });

    await test.step("while the read is out, the gate runs on the local preview and says so", async () => {
      await expect(strip).toHaveText(
        `Local preview: gate stays shut; waiting for ${AND} on X Layer (inputs 0x00)`,
      );
      await expect(machine.locator('[data-source="pending"]')).toBeVisible();
      await expect(machine.locator('[data-origin="chain"]')).toHaveCount(0);
    });

    await test.step("X Layer's answer names its block and moves the gate", async () => {
      firstRead.release();
      await expect(strip).toHaveText(
        `Sensor A=0 · Sensor B=0 → ${AND} returned 0 at block 73,700,001 → gate stays shut`,
      );
      await expect(
        machine.getByRole("region", { name: "X Layer result" }),
      ).toContainText("At block 73,700,001");
      await expect(
        machine.getByRole("region", { name: "X Layer result" }),
      ).toContainText("Answered by rpc.xlayer.tech");
    });

    await test.step("each toggle asks again and the new answer replaces the old", async () => {
      await page.getByRole("switch", { name: "Sensor A" }).press("Space");
      await expect(strip).toHaveText(
        `Sensor A=1 · Sensor B=0 → ${AND} returned 0 at block 73,700,002 → gate stays shut`,
      );
      await page.getByRole("switch", { name: "Sensor B" }).press("Space");
      await expect(strip).toHaveText(
        `Sensor A=1 · Sensor B=1 → ${AND} returned 1 at block 73,700,003 → gate opens`,
      );
      expect(chain.evals().map((call) => call.inputs)).toEqual([
        "0x00",
        "0x01",
        "0x03",
      ]);
    });
  });

  test("keeps the newest answer when a slow one for old inputs arrives later", async ({
    page,
    chain,
  }) => {
    await page.goto("/bench");
    const strip = causeSentence(page);
    const stale = chain.hold(
      ({ call }) =>
        call.kind === "aggregate" && call.evals[0]?.inputs === "0x00",
    );

    await page
      .getByRole("button", { name: `Install ${AND}`, exact: true })
      .click();
    await stale.arrived;
    await page.getByRole("switch", { name: "Sensor A" }).click();
    await page.getByRole("switch", { name: "Sensor B" }).click();
    await expect(strip).toHaveText(
      new RegExp(
        `^Sensor A=1 · Sensor B=1 → ${AND} returned 1 at block 73,700,00\\d → gate opens$`,
      ),
    );
    const fresh = await strip.textContent();

    const freshBlock = BigInt(
      /at block ([\d,]+)/.exec(fresh ?? "")?.[1]?.replaceAll(",", "") ?? "0",
    );

    stale.release();
    const late = await stale.settled;
    // The stale read gets an answer at a later block than the fresh one, unless the browser
    // dropped it first; either way it must not replace the answer on screen.
    expect(["answered", "dropped"]).toContain(late.outcome);
    expect(late.outcome === "dropped" || (late.block ?? 0n) > freshBlock).toBe(
      true,
    );
    test.info().annotations.push({
      type: "stale read",
      description: `${late.outcome}${late.block === undefined ? "" : ` at block ${late.block}`}`,
    });
    await page.waitForTimeout(500);
    await expect(strip).toHaveText(fresh ?? "");
    await expect(strip).not.toContainText("returned 0");
  });

  test("shows the failure and keeps the gate on the local preview when X Layer can't be reached", async ({
    page,
    chain,
  }) => {
    chain.setFailure(() => ({ kind: "unreachable" }));
    await page.goto("/bench");
    const strip = causeSentence(page);
    const machine = page.getByRole("region", { name: "Loading gate" });

    await page
      .getByRole("button", { name: `Install ${AND}`, exact: true })
      .click();
    await expect(strip).toContainText(
      "Local preview: gate stays shut. X Layer didn't answer.",
    );
    await expect(
      machine.getByRole("region", { name: "X Layer result" }),
    ).toContainText(
      "X Layer didn't answer. GateQuest tried all 4 public endpoints it reads from.",
    );
    await expect(machine.locator('[data-source="unavailable"]')).toBeVisible();
    await expect(machine.locator('[data-origin="chain"]')).toHaveCount(0);
    await expect(
      machine.getByRole("region", { name: "Local result" }),
    ).toContainText("Local preview from module tables");

    chain.setFailure(undefined);
    await causeStrip(page).getByRole("button", { name: "Retry" }).click();
    await expect(strip).toHaveText(
      new RegExp(
        `^Sensor A=0 · Sensor B=0 → ${AND} returned 0 at block 73,700,\\d{3} → gate stays shut$`,
      ),
    );
  });

  test("goes from the module's details to its page on X Layer and back into the bay", async ({
    page,
  }) => {
    await page.goto("/bench");
    await page
      .getByRole("button", { name: `Install ${AND}`, exact: true })
      .click();
    await page
      .getByRole("link", { name: `Open module page for ${AND}` })
      .click();

    await expect(page).toHaveURL(
      /\/m\/0x40dd85697dfBBa97887c6dD058d2396eDd83e826\/1$/,
    );
    await expect(
      page
        .getByRole("navigation", { name: "More" })
        .getByRole("link", { name: "Modules" }),
    ).toHaveAttribute("aria-current", "true");
    await expect(page.getByText("All 4 rows agree.")).toBeVisible();

    await page.getByRole("link", { name: "Use in the loading gate" }).click();
    await expect(page).toHaveURL(/\/bench\?module=and-gatesmith-1$/);
    const machine = page.getByRole("region", { name: "Loading gate" });
    await expect(
      machine.getByRole("button", {
        name: /^Logic bay: AND module #1 installed/,
      }),
    ).toBeVisible();
    await causeStrip(page)
      .getByRole("button", { name: "Check on X Layer" })
      .click();
    await expect(causeStrip(page)).toContainText(`${AND} returned 0 at block`);
  });
});

const GATESMITH_AND = getModule("and-gatesmith-1");
const LINKED_ID = 99n;
const LINK = `/bench?cpu=${GATESMITH_AND.cpu}&id=${LINKED_ID}`;

/** A circuit outside the curated list with the AND module's netlist, on GateSmith's processor. */
function linkedAnd(answer?: (inputs: readonly Bit[]) => Bit[]): FakeCircuit {
  return {
    cpu: GATESMITH_AND.cpu,
    id: LINKED_ID,
    nIn: 2,
    nOut: 1,
    gateCount: GATESMITH_AND.gateCount,
    netlist: GATESMITH_AND.netlist,
    owner: "0x1111111111111111111111111111111111111111",
    ...(answer ? { answer } : {}),
  };
}

test.describe("a circuit named by a link", () => {
  test.describe("whose processor answers as its netlist says", () => {
    test.use({ chainOptions: { circuits: [linkedAnd()] } });

    test("runs its own netlist in this browser and checks every row against X Layer", async ({
      page,
    }) => {
      await page.goto(LINK);
      const machine = page.getByRole("region", { name: "Loading gate" });
      await expect(
        machine.getByRole("button", {
          name: /^Logic bay: Unverified module #99 installed/,
        }),
      ).toBeVisible();
      await expect(
        page.getByText(
          /^X Layer answered all 4 rows at block [\d,]+, the same as this browser\.$/,
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("region", { name: /^Unverified circuit #99/ }),
      ).toContainText(
        "Worked out in this browser from its netlist, read from X Layer",
      );
    });

    test("comes back from another page without reading anything again", async ({
      page,
      chain,
    }) => {
      await page.goto(LINK);
      const bay = page
        .getByRole("region", { name: "Loading gate" })
        .getByRole("button", {
          name: /^Logic bay: Unverified module #99 installed/,
        });
      await expect(bay).toBeVisible();
      await expect(
        page.getByText(/^X Layer answered all 4 rows/),
      ).toBeVisible();
      const requests = chain.journal.length;

      await page
        .getByRole("navigation", { name: "More" })
        .getByRole("link", { name: "Proof" })
        .click();
      await expect(
        page.getByRole("heading", { level: 1, name: "Proof" }),
      ).toBeVisible();
      await page.goBack();
      await expect(bay).toBeVisible();
      await page.waitForTimeout(800);
      expect(chain.journal.length).toBe(requests);
    });
  });

  test.describe("whose processor answers differently from its netlist", () => {
    test.use({
      chainOptions: {
        circuits: [linkedAnd(([a, b]) => [a === 1 || b === 1 ? 1 : 0])],
      },
    });

    test("never lets X Layer's rows stand in for the local preview", async ({
      page,
    }) => {
      await page.goto(LINK);
      const machine = page.getByRole("region", { name: "Loading gate" });
      await expect(
        page.getByText(
          /^X Layer answers differently for inputs 0x01 and 0x02 at block [\d,]+\.$/,
        ),
      ).toBeVisible();
      // Both say 0 for 0x00, so that row agrees.
      await expect(
        machine.getByRole("region", { name: "X Layer result" }),
      ).toContainText("Matches local result");

      await page.getByRole("switch", { name: "Sensor A" }).click();
      await expect(causeSentence(page)).toHaveText(
        /^Sensor A=1 · Sensor B=0 → local result 0, unverified circuit #99 on 0x40dd…e826 returned 1 at block [\d,]+ → outputs disagree, machine stopped$/,
      );
      await expect(
        machine.getByRole("region", { name: "Local result" }),
      ).toContainText("Disagrees with X Layer");
    });
  });
});

test.describe("timing and announcements", () => {
  test("says which endpoint answered after another gave none, and how long the answer took", async ({
    page,
    chain,
  }) => {
    chain.setFailure(({ endpoint }) =>
      endpoint === "https://rpc.xlayer.tech"
        ? { kind: "unreachable" }
        : undefined,
    );
    await page.goto("/bench");
    await page
      .getByRole("button", { name: `Install ${AND}`, exact: true })
      .click();
    const result = page
      .getByRole("region", { name: "Loading gate" })
      .getByRole("region", { name: "X Layer result" });
    await expect(result).toContainText(
      "Answered by xlayerrpc.okx.com after rpc.xlayer.tech gave no answer",
    );
    await expect(result).toContainText(/Inputs 0x00, answered in [\d,]+ ms/);
  });

  test("announces an X Layer answer once it has settled, not the wait before it", async ({
    page,
    chain,
  }) => {
    await page.goto("/bench");
    const live = page
      .getByRole("region", { name: "Loading gate" })
      .locator('p[aria-live="polite"]');
    const held = chain.hold(({ call }) => call.kind === "aggregate");
    await page
      .getByRole("button", { name: `Install ${AND}`, exact: true })
      .click();
    await held.arrived;
    await page.waitForTimeout(400);
    await expect(live).toHaveText("");
    // A slow read says it is waiting once it passes the quiet window.
    await expect(live).toHaveText(/waiting for AND #1 on GateSmith/, {
      timeout: 4_000,
    });
    held.release();
    await expect(live).toHaveText(
      `Sensor A=0 · Sensor B=0 → ${AND} returned 0 at block 73,700,001 → gate stays shut`,
    );
  });
});
