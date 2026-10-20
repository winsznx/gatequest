import {
  type Address,
  PINNED_IMPLEMENTATIONS,
  X_LAYER,
} from "@gatequest/tapeout";

/**
 * When the deployment facts on the proof page were read: the factory's EIP-1967 slot, both beacons'
 * implementation(), owner() and isSealed() at this block (docs/ARCHITECTURE.md and the write-path
 * verification notes). They are records with a date, not live reads.
 */
export const DEPLOYMENT_READ = {
  block: 73_514_778,
  date: "2026-10-18",
} as const;

/** owner() of the factory at DEPLOYMENT_READ: a Safe 1.4.1 with a threshold of 3 and 5 owners. */
const FACTORY_OWNER: Address = "0xB3D85b42A045c1A88D800CAD0F55d2566a4D3138";

export interface DeployedContract {
  id: string;
  name: string;
  address: Address;
  role: string;
}

/** The implementations are the publish path's own pins, so this page shows what a publish checks. */
export const TAPEOUT_CONTRACTS: readonly DeployedContract[] = [
  {
    id: "factory",
    name: "Processor factory",
    address: X_LAYER.factory,
    role: "A UUPS proxy. It creates processors and answers isCPU, which GateQuest asks before it reads anything from a processor.",
  },
  {
    id: "factory-implementation",
    name: "Factory implementation",
    address: PINNED_IMPLEMENTATIONS.factoryImplementation,
    role: "The code behind the factory proxy.",
  },
  {
    id: "circuits-implementation",
    name: "Processor implementation",
    address: PINNED_IMPLEMENTATIONS.circuitsImplementation,
    role: "Every processor is an OpenZeppelin beacon proxy, and one shared beacon points all of them at this code.",
  },
  {
    id: "transistors-implementation",
    name: "Transistors implementation",
    address: PINNED_IMPLEMENTATIONS.transistorsImplementation,
    role: "Each processor's NAND and LATCH transistor tokens run this code through a second shared beacon.",
  },
  {
    id: "owner",
    name: "Factory owner",
    address: FACTORY_OWNER,
    role: "A Safe that needs 3 of its 5 owners to sign. The factory owns both beacons, so this Safe controls the code of every processor.",
  },
  {
    id: "multicall3",
    name: "Multicall3",
    address: X_LAYER.multicall3,
    role: "GateQuest bundles each eval with getBlockNumber() through it, so every answer carries the exact block it ran at.",
  },
];
