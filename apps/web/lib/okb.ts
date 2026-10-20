import { formatEther, formatGwei } from "viem";

/** An exact amount of OKB: 1300000000000000n -> "0.0013 OKB". */
export function formatOkb(wei: bigint): string {
  return `${formatEther(wei)} OKB`;
}

// A fixed locale keeps server and client output identical during hydration. Intl never switches to
// exponent notation, which tiny gas costs would get from Number.toPrecision.
const ESTIMATE = new Intl.NumberFormat("en-US", {
  maximumSignificantDigits: 3,
});

/** An estimate to three significant digits: 5089440000000n -> "0.00000509 OKB". */
export function formatOkbEstimate(wei: bigint): string {
  return `${ESTIMATE.format(Number(formatEther(wei)))} OKB`;
}

/** A gas price: 20000000n -> "0.02 gwei". */
export function formatGasPrice(wei: bigint): string {
  return `${ESTIMATE.format(Number(formatGwei(wei)))} gwei`;
}

const GROUPED = new Intl.NumberFormat("en-US");

/** A gas amount: 254799n -> "254,799". */
export function formatGas(gas: bigint): string {
  return GROUPED.format(gas);
}
