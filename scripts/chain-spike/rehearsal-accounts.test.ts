import { describe, expect, it } from "vitest";
import type { Address } from "../../packages/tapeout/src/index";
import {
  type AccountFork,
  type AccountState,
  prepareFreshAccounts,
  rehearsalAddress,
} from "./rehearsal-accounts";

const ONE_OKB = 10n ** 18n;
const AUTHOR = rehearsalAddress("author");
const OPERATOR = rehearsalAddress("operator");

/** A fork where the accounts in `used` hold a balance, and that records every write it is asked for. */
class FakeFork implements AccountFork {
  readonly writes: string[] = [];
  private readonly used: ReadonlySet<Address>;

  constructor(used: readonly Address[] = []) {
    this.used = new Set(used);
  }

  async readState(address: Address): Promise<AccountState> {
    return {
      balanceWei: this.used.has(address) ? 1n : 0n,
      nonce: 0,
      code: "0x",
    };
  }

  async fund(address: Address, wei: bigint): Promise<void> {
    this.writes.push(`fund ${address} ${wei}`);
  }

  async impersonate(address: Address): Promise<void> {
    this.writes.push(`impersonate ${address}`);
  }
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the promise to reject");
}

describe("prepareFreshAccounts", () => {
  it("writes nothing to the fork, the author included, when only the operator was used on mainnet", async () => {
    // #given an operator address someone funded on mainnet
    const fork = new FakeFork([OPERATOR]);
    // #when
    await rejection(
      prepareFreshAccounts(fork, ["author", "operator"] as const, ONE_OKB),
    );
    // #then
    expect(fork.writes).toEqual([]);
  });

  it("names the account that is not fresh", async () => {
    // #given
    const fork = new FakeFork([OPERATOR]);
    // #when
    const error = await rejection(
      prepareFreshAccounts(fork, ["author", "operator"] as const, ONE_OKB),
    );
    // #then
    expect(error).toMatchObject({
      message: `operator ${OPERATOR} is not fresh on mainnet: balance 1, nonce 0, code 0x`,
    });
  });

  it("funds and impersonates every account once all of them are fresh", async () => {
    // #given
    const fork = new FakeFork();
    // #when
    await prepareFreshAccounts(fork, ["author", "operator"] as const, ONE_OKB);
    // #then
    expect(fork.writes).toEqual([
      `fund ${AUTHOR} ${ONE_OKB}`,
      `impersonate ${AUTHOR}`,
      `fund ${OPERATOR} ${ONE_OKB}`,
      `impersonate ${OPERATOR}`,
    ]);
  });

  it("keeps the addresses earlier rehearsals used", () => {
    // #given the author and operator of evidence/chain/fork-rehearsal-2026-10-19.json
    // #when / #then
    expect([AUTHOR, OPERATOR]).toEqual([
      "0x8a90761e74987c4eFd60A7dFe7Cc1d124e3b5c1A",
      "0x02652D9B94AD7f4026c27D3EEaa87c1bBe6B95B1",
    ]);
  });
});
