import type { Address } from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import {
  publishNetwork,
  publishRpcFrom,
  publishTargetFrom,
} from "./publish-config";

/** The GateQuest processor createCPU made on the fork in evidence/chain/fork-rehearsal-2026-10-19T22-19-13Z.json. */
const PINNED = {
  cpu: "0x801D91fd7859344672eEfEeEb8730F22Aa817B08" as Address,
  name: "GateQuest",
};
/** CPU #0 on X Layer. */
const CPU_0 = "0x839bdD6fa7A66416A609A735e11DE5411B98574e";

describe("publishTargetFrom", () => {
  it("publishes to the pinned processor when no override is set", () => {
    // #given
    const override = undefined;
    // #when
    const target = publishTargetFrom(override, PINNED);
    // #then
    expect(target).toEqual({
      ok: true,
      value: { cpu: PINNED.cpu, name: "GateQuest", origin: "pinned" },
    });
  });

  it("has no target before GateQuest's processor is pinned", () => {
    // #given
    const pinned = null;
    // #when
    const target = publishTargetFrom("", pinned);
    // #then
    expect(target).toEqual({ ok: true, value: null });
  });

  it("takes an override over the pinned processor, checksummed", () => {
    // #given
    const override = CPU_0.toLowerCase();
    // #when
    const target = publishTargetFrom(override, PINNED);
    // #then
    expect(target).toEqual({
      ok: true,
      value: { cpu: CPU_0, name: null, origin: "override" },
    });
  });

  it("switches publishing off for an override that is not an address", () => {
    // #given
    const override = "0x839b";
    // #when
    const target = publishTargetFrom(override, PINNED);
    // #then
    expect(target).toEqual({
      ok: false,
      problem:
        'NEXT_PUBLIC_PUBLISH_TARGET_CPU is "0x839b", which is not an address.',
    });
  });
});

describe("publishRpcFrom", () => {
  it("leaves the public X Layer endpoints in place by default", () => {
    // #given
    const override = undefined;
    // #when
    const rpc = publishRpcFrom(override, undefined);
    // #then
    expect(rpc).toEqual({ ok: true, value: {} });
  });

  it("sends quotes and confirmations to one public endpoint without allowing a local fork", () => {
    // #given
    const override = "https://xlayerrpc.okx.com";
    // #when
    const rpc = publishRpcFrom(override, undefined);
    // #then
    expect(rpc).toEqual({
      ok: true,
      value: { rpcUrls: ["https://xlayerrpc.okx.com"] },
    });
  });

  it("allows a local fork only when NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK asks for one", () => {
    // #given
    const override = "http://127.0.0.1:8545";
    // #when
    const rpc = publishRpcFrom(override, "1");
    // #then
    expect(rpc).toEqual({
      ok: true,
      value: { rpcUrls: ["http://127.0.0.1:8545"], allowLocalFork: true },
    });
  });

  it("switches publishing off for a local endpoint nobody allowed", () => {
    // #given
    const override = "http://127.0.0.1:8545";
    // #when
    const rpc = publishRpcFrom(override, undefined);
    // #then
    expect(rpc).toEqual({
      ok: false,
      problem:
        "NEXT_PUBLIC_PUBLISH_RPC_URL is http://127.0.0.1:8545, a loopback or private-network address. A local fork answers as chain 196 too, so publishing to one also needs NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK=1, which labels everything read there as the fork's.",
    });
  });

  it.each([
    ["no endpoint", undefined, "1"],
    ["a public endpoint", "https://rpc.xlayer.tech", "1"],
    ["a value other than 1", "http://127.0.0.1:8545", "yes"],
  ])("switches publishing off when the fork setting is given with %s", (_case, override, allow) => {
    // #given / #when
    const rpc = publishRpcFrom(override, allow);
    // #then
    expect(rpc.ok).toBe(false);
  });

  it("switches publishing off for an endpoint without a scheme", () => {
    // #given
    const override = "localhost:8545";
    // #when
    const rpc = publishRpcFrom(override, "1");
    // #then
    expect(rpc.ok).toBe(false);
  });
});

describe("publishNetwork", () => {
  it("names the local fork before any answer arrives, and X Layer otherwise", () => {
    // #given
    const settings = [
      {},
      { rpcUrls: ["https://xlayerrpc.okx.com"] },
      { rpcUrls: ["http://127.0.0.1:8545"], allowLocalFork: true },
    ];
    // #when
    const networks = settings.map(publishNetwork);
    // #then
    expect(networks).toEqual(["x-layer", "x-layer", "local-fork"]);
  });
});
