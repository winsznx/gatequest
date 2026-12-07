import type { Address, Hex } from "./types";

/** EIP-1967 implementation slot, keccak256("eip1967.proxy.implementation") - 1. The factory proxy keeps its logic address here. */
export const EIP1967_IMPLEMENTATION_SLOT: Hex =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

/**
 * The two UpgradeableBeacons the factory created in `initialize`: every processor's circuits proxy
 * and transistors proxy delegate to whatever their beacon names. The factory has no setter for
 * them, so only a factory upgrade could move them, and the factory implementation is pinned too.
 */
export const TAPEOUT_BEACONS = Object.freeze({
  circuits: "0xf70d1ed4f62CF3780157B0b421b7E2F45bD0991C",
  transistors: "0x1059Ad62cAbB6a6925bb65aA617300556c60A51B",
} as const satisfies Record<string, Address>);

/** What the publish path compares with the live deployment before every signature. */
export interface ImplementationPins {
  /** Logic behind the factory proxy (its EIP-1967 implementation slot). */
  factoryImplementation: Address;
  /** `implementation()` of the transistors beacon. */
  transistorsImplementation: Address;
  /** `implementation()` of the circuits beacon: the code every processor runs. */
  circuitsImplementation: Address;
  /** keccak256 of the circuits implementation's runtime code. */
  circuitsCodeHash: Hex;
}

/**
 * The implementations GateQuest reviewed. Transistors and circuits were read live at X Layer block
 * 73,514,778 (2026-10-18); their OKLink-verified sources recompile to the same executable bytecode,
 * and since factory 0xb41c… (block 73,915,513) renounced both beacons' ownership, that code is
 * frozen. The factory implementation was re-pinned on 2026-12-07 at block 77,885,466 to
 * 0x336e9f0f…, which OKLink has not verified. Its selector diff against the verified 0xb41c… adds
 * BEM-priced createCPU (deployFee via transferFrom) and a second transistors beacon for new CPUs,
 * and keeps isCPU, the only factory call Circuits.tapeout makes (for each REF target). Live checks:
 * isCPU(CPU #0) true, isCPU(0x…dEaD) false, both beacon owners 0x0. Notes in
 * internal/research/tapeout-xlayer-source/factory-v2/. The factory is still not sealed, so its
 * owner (a 3-of-5 Safe) can change isCPU again; a publish stops when any of these differs.
 */
export const PINNED_IMPLEMENTATIONS: Readonly<ImplementationPins> =
  Object.freeze({
    factoryImplementation: "0x336e9F0F4c3fEe7C8c803377e4DEA00293f4ae2a",
    transistorsImplementation: "0x265bf10faB9ddEC0eE0A649C6B9DB845f1b9a06b",
    circuitsImplementation: "0x977f217887E085D298Cb3819cDAD5A0ee35F29B2",
    circuitsCodeHash:
      "0x7a15c353205e5245f40f5f5524542a982a4bb3b9a28476e4f10845163f941b30",
  });

/**
 * keccak256 of a processor's runtime code. Every processor is a 295-byte OpenZeppelin v5
 * BeaconProxy that keeps the circuits beacon in its code as an immutable, so this one hash pins the
 * proxy and the beacon it delegates to. CPU #0 and CPU #254 had it at X Layer block 73,677,291
 * (2026-10-19, fixtures/processor-proxy-code.json), and so did the processor createCPU made on the
 * fork in evidence/chain/fork-rehearsal-2026-10-19.json (check gatequest-code). A contract the
 * factory lists in isCPU without this code would not be a processor the factory created.
 */
export const PINNED_PROCESSOR_CODE_HASH: Hex =
  "0x57aa306fd0be97087da3534e03398f5ff4efd533b5be4e45a405ce86fa6717d5";

/**
 * keccak256 of a processor's transistors contract's runtime code: the same 295-byte BeaconProxy as
 * the processor's, with the transistors beacon as its immutable instead, so this one hash pins the
 * proxy and the beacon it delegates to. Read live on 2026-10-20 at X Layer block 73,686,416 from
 * rpc.xlayer.tech: CPU #0's transistors 0xbe0e…e26D and CPU #254's 0xeDDe…a941 both had it
 * (fixtures/transistors-proxy-code.json), as did CPU #0's and the new processor's on the fork in
 * evidence/chain/fork-rehearsal-2026-10-19.json (gatequestProcessor.code), and the one
 * processor-setup.fork.test.ts creates. A copy of this code anyone deploys has the same hash, so a
 * transistors contract also has to be the one a registered processor names in transistors().
 */
export const PINNED_TRANSISTORS_PROXY_CODE_HASH: Hex =
  "0x393e8ae4a91482c3c172adb22b95a659007edd781d2125ed01bd0f0d701ed436";

/** OpenZeppelin UpgradeableBeacon; selector 0x5c60da1b confirmed with `cast selectors` on the beacon code. */
export const beaconAbi = [
  {
    type: "function",
    name: "implementation",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
] as const;
