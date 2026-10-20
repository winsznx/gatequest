import { expect, test } from "./fixtures";

const XOR_PAGE = "/m/0x839bdD6fa7A66416A609A735e11DE5411B98574e/1";

test.describe("a module's page", () => {
  test("reads the XOR's truth table from X Layer and lines it up with this browser's evaluation", async ({
    page,
    chain,
  }) => {
    await page.goto(XOR_PAGE);
    await expect(page.getByText("All 4 rows agree.")).toBeVisible();

    const table = page.getByRole("table", { name: /Truth table/ });
    const rows = table.locator("tbody tr");
    await expect(rows).toHaveCount(4);
    await expect(rows.filter({ hasText: "Match" })).toHaveCount(4);
    // Each row: its two input bits, then the output from X Layer, this browser and the pinned table.
    const values = await rows.evaluateAll((elements) =>
      elements.map((row) => {
        const cells = [...row.querySelectorAll("td")];
        const inputs = cells
          .slice(0, 2)
          .map((cell) => cell.textContent?.trim());
        const outputs = [...row.querySelectorAll("[data-value]")].map((pill) =>
          pill.getAttribute("data-value"),
        );
        return [...inputs, ...outputs].join(" ");
      }),
    );
    expect(values).toEqual([
      "0 0 0 0 0",
      "1 0 1 1 1",
      "0 1 1 1 1",
      "1 1 0 0 0",
    ]);

    // One aggregate3 read answered all four rows, at one block.
    expect(chain.evals().map((call) => call.inputs)).toEqual([
      "0x00",
      "0x01",
      "0x02",
      "0x03",
    ]);
    await expect(
      page.getByText(/answered by rpc\.xlayer\.tech in 1 eth_call/),
    ).toBeVisible();
  });
});
