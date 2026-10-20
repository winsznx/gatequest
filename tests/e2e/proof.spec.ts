import { expect, test } from "./fixtures";

test.describe("the proof page's measurement", () => {
  test("times each read from the request to the answer and announces the batch", async ({
    page,
    chain,
  }) => {
    chain.setFailure(({ endpoint }) =>
      endpoint === "https://rpc.xlayer.tech"
        ? { kind: "unreachable" }
        : undefined,
    );
    await page.goto("/proof");
    await page
      .getByRole("button", { name: "Run three reads on X Layer" })
      .click();
    const reads = page.getByRole("table", { name: "Reads from this browser" });
    await expect(reads.locator("tbody tr")).toHaveCount(3);
    await expect(
      page.getByRole("button", { name: "Run three reads again" }),
    ).toBeVisible();
    await expect(reads).toContainText(
      "xlayerrpc.okx.com after rpc.xlayer.tech gave no answer",
    );
    await expect(
      page.getByRole("status").filter({ hasText: "3 reads answered" }),
    ).toHaveText(
      /^3 reads answered at blocks [\d,]+, [\d,]+, [\d,]+, in [\d,]+ ms, [\d,]+ ms, [\d,]+ ms\.$/,
    );
  });
});
