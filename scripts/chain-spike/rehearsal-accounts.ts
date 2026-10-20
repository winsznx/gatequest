import { getAddress, keccak256, toHex } from "viem";
import type { Address, Hex } from "../../packages/tapeout/src/index";

export interface AccountState {
  balanceWei: bigint;
  nonce: number;
  code: Hex;
}

/** What preparing the rehearsal's accounts needs from the fork. */
export interface AccountFork {
  readState(address: Address): Promise<AccountState>;
  /** anvil_setBalance */
  fund(address: Address, wei: bigint): Promise<void>;
  /** anvil_impersonateAccount */
  impersonate(address: Address): Promise<void>;
}

export interface FreshAccount<Role extends string> {
  role: Role;
  address: Address;
  /** The address is the last 20 bytes of keccak256 of this text, so nobody holds a key for it. */
  derivedFrom: string;
  atForkBlock: AccountState;
  fundedOnForkWei: bigint;
}

/** The text a role's address is derived from. Earlier rehearsals used the same, so the addresses stay the same. */
export function derivationOf(role: string): string {
  return `gatequest/rehearse-seed/${role}`;
}

export function rehearsalAddress(role: string): Address {
  return getAddress(`0x${keccak256(toHex(derivationOf(role))).slice(-40)}`);
}

/**
 * Reads the address of every role first, and only when all of them are fresh (no balance, no nonce,
 * no code at the fork block) funds and impersonates them. One address someone has used on mainnet
 * fails the step before anything is written to the fork, so no funded, impersonated account is left
 * behind for later steps to publish with.
 */
export async function prepareFreshAccounts<Role extends string>(
  fork: AccountFork,
  roles: readonly Role[],
  fundWei: bigint,
): Promise<FreshAccount<Role>[]> {
  const candidates = await Promise.all(
    roles.map(async (role) => {
      const address = rehearsalAddress(role);
      return {
        role,
        address,
        derivedFrom: derivationOf(role),
        atForkBlock: await fork.readState(address),
      };
    }),
  );
  const used = candidates.filter(({ atForkBlock }) => !isFresh(atForkBlock));
  if (used.length > 0) {
    throw new Error(
      used
        .map(
          ({ role, address, atForkBlock }) =>
            `${role} ${address} is not fresh on mainnet: balance ${atForkBlock.balanceWei}, nonce ${atForkBlock.nonce}, code ${atForkBlock.code}`,
        )
        .join("; "),
    );
  }
  for (const { address } of candidates) {
    await fork.fund(address, fundWei);
    await fork.impersonate(address);
  }
  return candidates.map((candidate) => ({
    ...candidate,
    fundedOnForkWei: fundWei,
  }));
}

function isFresh({ balanceWei, nonce, code }: AccountState): boolean {
  return balanceWei === 0n && nonce === 0 && code === "0x";
}
