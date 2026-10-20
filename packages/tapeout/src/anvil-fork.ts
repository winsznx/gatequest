/**
 * Test support for the *.fork.test.ts files, which send real transactions to a local anvil fork of
 * X Layer named by PUBLISH_FORK_RPC. Nothing here runs outside those tests. Every request goes
 * through forkRpc, which refuses anything but a local node, so no transaction can reach a public
 * RPC, and every sender is a synthetic address that nobody holds a key for, which anvil impersonates.
 */
import { getAddress, keccak256, numberToHex, toHex } from "viem";
import { TapeoutChainError } from "./errors";
import type { Address, Hex } from "./types";
import type { WalletTransaction } from "./write-path";

const LOCAL_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "localhost",
  "[::1]",
]);

export const ONE_OKB = 10n ** 18n;

/**
 * anvil loads forked state lazily, one upstream read at a time through the paced relay, so the
 * first quote on a cold fork takes many seconds.
 */
export const COLD_FORK_TIMEOUT_MS = 300_000;

/**
 * A quote reads with the write paths' 10 s per attempt, which a cold fork can overrun while it
 * fetches state. What a timed-out attempt fetched stays in anvil's cache, so the next one gets further.
 */
const QUOTE_ATTEMPTS = 4;

/** Takes a quote again while the cold fork is too slow to answer it in time. */
export async function onSlowFork<T>(quote: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await quote();
    } catch (error) {
      const slowFork =
        error instanceof TapeoutChainError &&
        (error.code === "RPC_TIMEOUT" || error.code === "RPC_UNAVAILABLE");
      if (!slowFork || attempt >= QUOTE_ATTEMPTS) throw error;
    }
  }
}

/** A JSON-RPC request to the fork. Anything but a local node is refused, so no write can reach a public RPC. */
export async function forkRpc(
  url: string,
  method: string,
  params: readonly unknown[],
): Promise<unknown> {
  if (!LOCAL_HOSTS.has(new URL(url).hostname)) {
    throw new Error(`PUBLISH_FORK_RPC must be a local anvil node, got ${url}`);
  }
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body: unknown = await response.json();
  if (!isRecord(body) || "error" in body || !("result" in body)) {
    throw new Error(`${method} failed on the fork: ${JSON.stringify(body)}`);
  }
  return body.result;
}

/** Refuses anything but an anvil node forked from chain 196. */
export async function assertAnvilForkOfXLayer(url: string): Promise<void> {
  const info = await forkRpc(url, "anvil_nodeInfo", []);
  const environment = isRecord(info) ? info.environment : undefined;
  const forkConfig = isRecord(info) ? info.forkConfig : undefined;
  if (
    !isRecord(environment) ||
    environment.chainId !== 196 ||
    !isRecord(forkConfig) ||
    typeof forkConfig.forkBlockNumber !== "number"
  ) {
    throw new Error(
      `PUBLISH_FORK_RPC is not an anvil fork of X Layer: ${JSON.stringify(info)}`,
    );
  }
}

/** An address derived from a label, so it has no key, no history and no transistors anywhere. */
export function syntheticAddress(scope: string, label: string): Address {
  return getAddress(
    `0x${keccak256(toHex(`gatequest/${scope}/${label}`)).slice(-40)}`,
  );
}

/** syntheticAddress(scope, label), after checking the fork knows nothing about it. */
export async function freshAddress(
  url: string,
  scope: string,
  label: string,
): Promise<Address> {
  const address = syntheticAddress(scope, label);
  const [balance, nonce, code] = await Promise.all([
    forkRpc(url, "eth_getBalance", [address, "latest"]),
    forkRpc(url, "eth_getTransactionCount", [address, "latest"]),
    forkRpc(url, "eth_getCode", [address, "latest"]),
  ]);
  if (balance !== "0x0" || nonce !== "0x0" || code !== "0x") {
    throw new Error(`${address} (${label}) is not fresh on the fork`);
  }
  return address;
}

/** A fresh address with 1 OKB on the fork, impersonated so the fork accepts its transactions. */
export async function fundedAccount(
  url: string,
  scope: string,
  label: string,
): Promise<Address> {
  const account = await freshAddress(url, scope, label);
  await forkRpc(url, "anvil_setBalance", [account, numberToHex(ONE_OKB)]);
  await forkRpc(url, "anvil_impersonateAccount", [account]);
  return account;
}

/** Sends a prepared transaction the way the user's wallet would: from the quoted account. Fork only. */
export async function sendAsWallet(
  url: string,
  transaction: WalletTransaction,
): Promise<Hex> {
  const txHash = await forkRpc(url, "eth_sendTransaction", [
    {
      from: transaction.from,
      to: transaction.to,
      data: transaction.data,
      value: numberToHex(transaction.value),
      gas: numberToHex(transaction.gas),
    },
  ]);
  if (typeof txHash !== "string" || !/^0x[0-9a-f]{64}$/i.test(txHash)) {
    throw new Error(`eth_sendTransaction returned ${String(txHash)}`);
  }
  return `0x${txHash.slice(2)}`;
}

export async function balanceOf(
  url: string,
  address: Address,
): Promise<bigint> {
  const balance = await forkRpc(url, "eth_getBalance", [address, "latest"]);
  if (typeof balance !== "string") {
    throw new Error(`eth_getBalance returned ${String(balance)}`);
  }
  return BigInt(balance);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
