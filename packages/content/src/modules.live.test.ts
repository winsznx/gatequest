import {
  type CircuitRef,
  createTapeoutReader,
  encodeNetlist,
  explainChainError,
  indexToBits,
  type TapeoutReader,
  X_LAYER,
} from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import { bytesToHex } from "./hex";
import { CURATED_MODULES } from "./modules";

const RPC_URLS = [X_LAYER.rpcUrls[0], "https://xlayerrpc.okx.com"];
const ATTEMPTS_PER_ENDPOINT = 4;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Retries a read that failed for a transient reason, then moves to the next endpoint. */
async function readLive<T>(
  readers: readonly TapeoutReader[],
  read: (reader: TapeoutReader) => Promise<T>,
): Promise<T> {
  let lastError: unknown = new Error("no X Layer endpoint configured");
  for (const reader of readers) {
    for (let attempt = 1; attempt <= ATTEMPTS_PER_ENDPOINT; attempt++) {
      try {
        return await read(reader);
      } catch (error) {
        lastError = error;
        if (!explainChainError(error).retryable) throw error;
        await sleep(1_000 * 2 ** (attempt - 1));
      }
    }
  }
  throw lastError;
}

describe.skipIf(process.env.LIVE_RPC !== "1")(
  "curated modules on X Layer (LIVE_RPC=1)",
  () => {
    it("still answer with their pinned circuitInfo, netlist bytes and truth tables", async () => {
      // #given
      const readers = RPC_URLS.map((rpcUrl) =>
        createTapeoutReader({ rpcUrl, timeoutMs: 30_000 }),
      );

      // #when
      const live = [];
      for (const module of CURATED_MODULES) {
        const ref: CircuitRef = {
          cpu: module.cpu,
          id: BigInt(module.circuitId),
        };
        const circuitInfo = await readLive(readers, (reader) =>
          reader.getCircuitInfo(ref),
        );
        const netlist = await readLive(readers, (reader) =>
          reader.getNetlist(ref),
        );
        const rows = await readLive(readers, (reader) =>
          reader.evaluateMany(
            ref,
            module.truthTable.map((_, index) => indexToBits(index, module.nIn)),
            { nOut: module.nOut },
          ),
        );
        const [first] = rows;
        console.info(
          `[live] ${module.key}: ${rows.length} eval rows at block ${first?.blockNumber} via ${first?.rpcUrl}`,
        );
        live.push({
          key: module.key,
          circuitInfo,
          netlist: bytesToHex(encodeNetlist(netlist.elements)),
          truthTable: rows.map((row) => row.outputs),
        });
      }

      // #then
      expect(live).toEqual(
        CURATED_MODULES.map((module) => ({
          key: module.key,
          circuitInfo: {
            nIn: module.nIn,
            nOut: module.nOut,
            nState: module.nState,
            gateCount: module.gateCount,
          },
          netlist: module.netlist.toLowerCase(),
          truthTable: module.truthTable,
        })),
      );
    }, 600_000);
  },
);
