import { SEED_HOST } from "@gatequest/content";
import {
  type Address,
  type ChainNetwork,
  endpointsNetwork,
} from "@gatequest/tapeout";
import { getAddress, isAddress } from "viem";

/*
 * Where publishing goes: SEED_HOST from @gatequest/content, which is GateQuest's own processor once
 * one is pinned and X Layer CPU #0 (OnlyTestXLayer) until then, since createCPU now charges 0.1
 * BEM rather than OKB. Three build-time settings exist for development and tests only:
 *
 * NEXT_PUBLIC_PUBLISH_TARGET_CPU        another registered processor to publish to, such as one
 *                                       created on a local fork for a rehearsal.
 * NEXT_PUBLIC_PUBLISH_RPC_URL           one RPC endpoint for publish quotes and confirmations.
 * NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK  "1" to let that endpoint be a loopback or private-network
 *                                       address, such as an anvil fork of X Layer. A fork answers
 *                                       as chain 196 too, so a local endpoint is refused without
 *                                       it. Everything read there is marked "local-fork", and the
 *                                       pages say it comes from the fork, never from X Layer.
 *
 * Next inlines NEXT_PUBLIC_ values into the browser bundle by their literal names, so each is
 * read once, here. A setting that is set but malformed switches publishing off rather than being
 * ignored, so a test never publishes somewhere it did not mean to.
 */

export type Configured<T> =
  | { ok: true; value: T }
  | { ok: false; problem: string };

export interface PublishTarget {
  cpu: Address;
  /** The processor's pinned name, or null for an override, whose name GateQuest has not pinned. */
  name: string | null;
  origin: "pinned" | "override";
}

/** RPC options for quotes and confirmations; empty means X Layer's public endpoints. */
export interface PublishRpc {
  rpcUrls?: readonly string[];
  /** Set only when NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK asks for a local fork. */
  allowLocalFork?: boolean;
}

export interface Publishing {
  /** null only when no processor is pinned and no override is set; the app always passes SEED_HOST. */
  target: PublishTarget | null;
  rpc: PublishRpc;
}

/** The pinned processor, or the override when one is set. */
export function publishTargetFrom(
  override: string | undefined,
  pinned: { cpu: Address; name: string } | null,
): Configured<PublishTarget | null> {
  const value = override?.trim() ?? "";
  if (value === "") {
    return {
      ok: true,
      value:
        pinned === null
          ? null
          : { cpu: pinned.cpu, name: pinned.name, origin: "pinned" },
    };
  }
  if (!isAddress(value, { strict: false })) {
    return {
      ok: false,
      problem: `NEXT_PUBLIC_PUBLISH_TARGET_CPU is "${value}", which is not an address.`,
    };
  }
  return {
    ok: true,
    value: { cpu: getAddress(value), name: null, origin: "override" },
  };
}

/**
 * RPC options from NEXT_PUBLIC_PUBLISH_RPC_URL and NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK: one http(s)
 * endpoint, which is a local fork only when the second setting says so.
 */
export function publishRpcFrom(
  override: string | undefined,
  allowLocalFork: string | undefined,
): Configured<PublishRpc> {
  const value = override?.trim() ?? "";
  const allow = allowLocalFork?.trim() ?? "";
  if (allow !== "" && allow !== "1") {
    return {
      ok: false,
      problem: `NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK is "${allow}". Set it to 1, or leave it out.`,
    };
  }
  if (value === "") {
    return allow === ""
      ? { ok: true, value: {} }
      : {
          ok: false,
          problem:
            "NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK is set, but NEXT_PUBLIC_PUBLISH_RPC_URL names no local fork to publish to.",
        };
  }
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) {
    return {
      ok: false,
      problem: `NEXT_PUBLIC_PUBLISH_RPC_URL is "${value}", which is not an http or https URL.`,
    };
  }
  const local = endpointsNetwork([value]) === "local-fork";
  if (local && allow === "") {
    return {
      ok: false,
      problem: `NEXT_PUBLIC_PUBLISH_RPC_URL is ${value}, a loopback or private-network address. A local fork answers as chain 196 too, so publishing to one also needs NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK=1, which labels everything read there as the fork's.`,
    };
  }
  if (!local && allow !== "") {
    return {
      ok: false,
      problem: `NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK is set, but ${value} is not a loopback or private-network address.`,
    };
  }
  return {
    ok: true,
    value: local
      ? { rpcUrls: [value], allowLocalFork: true }
      : { rpcUrls: [value] },
  };
}

/** The network quotes and confirmations through these options are marked with. */
export function publishNetwork(rpc: PublishRpc): ChainNetwork {
  return rpc.rpcUrls === undefined ? "x-layer" : endpointsNetwork(rpc.rpcUrls);
}

function publishingFrom(
  target: Configured<PublishTarget | null>,
  rpc: Configured<PublishRpc>,
): Configured<Publishing> {
  if (!target.ok) return target;
  if (!rpc.ok) return rpc;
  return { ok: true, value: { target: target.value, rpc: rpc.value } };
}

/** Where this build sends publish quotes and confirmations. */
export const PUBLISH_RPC: Configured<PublishRpc> = publishRpcFrom(
  process.env.NEXT_PUBLIC_PUBLISH_RPC_URL,
  process.env.NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK,
);

/**
 * The network this build's publish answers come from, known before any of them arrives, so every
 * step can say so from the start. X Layer when the settings switched publishing off.
 */
export const PUBLISH_NETWORK: ChainNetwork = PUBLISH_RPC.ok
  ? publishNetwork(PUBLISH_RPC.value)
  : "x-layer";

/** Where this build publishes, with its development settings applied. */
export const PUBLISHING: Configured<Publishing> = publishingFrom(
  publishTargetFrom(process.env.NEXT_PUBLIC_PUBLISH_TARGET_CPU, SEED_HOST),
  PUBLISH_RPC,
);
