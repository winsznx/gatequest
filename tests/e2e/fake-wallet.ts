import type { BrowserContext } from "@playwright/test";
import {
  type Address,
  getAddress,
  type Hex,
  isAddress,
  keccak256,
  toHex,
} from "viem";

/*
 * A browser wallet for the end-to-end tests and the fork rehearsal. An init script announces it
 * on every page (EIP-6963) with a provider whose requests come here through a function Playwright
 * exposes, so a test decides what the wallet does: which account it shares, which chain it is on,
 * what the user approves or declines, and where a signed transaction goes. It holds no key and
 * signs nothing: a transaction goes to its network as it is, which mines it (the fake chain) or
 * sends it from an impersonated account (an anvil fork).
 */

/**
 * The node the wallet sends to once the user approves: the fake chain, which mines a transaction
 * at once, or an anvil fork, which sends it from an impersonated account.
 */
export interface WalletNetwork {
  /** The chain id of that network: X Layer's 196, for the fake chain and an anvil fork alike. */
  chainId(): number;
  /** JSON-RPC: eth_sendTransaction and eth_getTransactionByHash. Rejects with { code, message }. */
  request(method: string, params: readonly unknown[]): Promise<unknown>;
}

/** One request the page made of the wallet. */
export interface WalletRequest {
  method: string;
  params: readonly unknown[];
}

export interface FakeWalletOptions {
  /** The name the wallet announces. */
  name?: string;
  /** The account it shares. */
  account?: Address;
  /** The chain it is on when the page loads; X Layer's by default. */
  chainId?: number;
  /** Chains it can switch to without being told about them first; X Layer is not one by default. */
  knownChains?: readonly number[];
  /**
   * Signs a request for the chain it was on when the request arrived, as wallets with a network
   * per site do, so switching networks while the prompt is open does not change where it goes.
   */
  bindsToArrivalChain?: boolean;
  /**
   * How it answers eth_getTransactionByHash: from its network ("network", the default), from the
   * chain it is on now, which knows nothing of X Layer's transactions ("current-chain"), or never.
   */
  lookUp?: "network" | "current-chain" | "never";
}

/** What the page's provider receives back: a result, or an EIP-1193 error. */
type WalletAnswer =
  | { result: unknown }
  | { error: { code: number; message: string } };

interface AnnounceArguments {
  binding: string;
  info: { uuid: string; name: string; icon: string; rdns: string };
}

const BINDING = "__gatequestTestWallet";
/** A 1x1 transparent GIF: EIP-6963 asks for a data URI, and the picker shows it as an image. */
const ICON =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const ETHEREUM = 1;

/** A hash for a transaction sent to a chain the tests do not run. */
function elsewhereHash(chainId: number, nonce: number): Hex {
  return keccak256(toHex(`gatequest/e2e/elsewhere/${chainId}/${nonce}`));
}

/** Runs in the page: announces the wallet and forwards every request to the test. */
function announceWallet({ binding, info }: AnnounceArguments): void {
  const provider = {
    async request(args: {
      method: string;
      params?: unknown;
    }): Promise<unknown> {
      const send: unknown = Reflect.get(window, binding);
      if (typeof send !== "function") {
        throw new Error("The test wallet is not connected to the test.");
      }
      const answer: unknown = await send({
        method: args.method,
        params: args.params ?? [],
      });
      if (typeof answer !== "object" || answer === null) {
        throw new Error("The test wallet gave no answer.");
      }
      if ("error" in answer) {
        const { error } = answer;
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? error.code
            : 4200;
        const message =
          typeof error === "object" && error !== null && "message" in error
            ? String(error.message)
            : "The test wallet refused the request.";
        throw Object.assign(new Error(message), { code });
      }
      return "result" in answer ? answer.result : undefined;
    },
  };
  const detail = Object.freeze({ info: Object.freeze({ ...info }), provider });
  const announce = (): void => {
    window.dispatchEvent(
      new CustomEvent("eip6963:announceProvider", { detail }),
    );
  };
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
}

function decline(message: string): WalletAnswer {
  return { error: { code: 4001, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function chainIdOf(value: unknown): number | undefined {
  return isRecord(value) &&
    typeof value.chainId === "string" &&
    /^0x[0-9a-f]+$/i.test(value.chainId)
    ? Number.parseInt(value.chainId, 16)
    : undefined;
}

function isHex(value: unknown): value is Hex {
  return typeof value === "string" && /^0x[0-9a-fA-F]*$/.test(value);
}

function hexField(record: Record<string, unknown>, field: string): Hex {
  const value = record[field];
  if (!isHex(value)) {
    throw new Error(`eth_sendTransaction has no hex ${field}`);
  }
  return value;
}

function addressField(record: Record<string, unknown>, field: string): Address {
  const value = record[field];
  if (typeof value !== "string" || !isAddress(value, { strict: false })) {
    throw new Error(`eth_sendTransaction has no address in ${field}`);
  }
  return getAddress(value);
}

interface PendingHold {
  method: string;
  arrive: (request: WalletRequest) => void;
  released: Promise<void>;
}

/** A transaction the wallet signed for a chain that is not its network's, as it reports it. */
interface ElsewhereTransaction {
  chainId: number;
  record: Record<string, unknown>;
}

export class FakeWallet {
  readonly requests: WalletRequest[] = [];
  readonly name: string;
  readonly account: Address;
  private currentChain: number;
  private readonly knownChains: Set<number>;
  private readonly declines: string[] = [];
  private readonly holds: PendingHold[] = [];
  private readonly bindsToArrivalChain: boolean;
  private readonly lookUp: NonNullable<FakeWalletOptions["lookUp"]>;
  private readonly elsewhere = new Map<string, ElsewhereTransaction>();
  private sendsElsewhere: number | null = null;

  constructor(
    private readonly network: WalletNetwork,
    options: FakeWalletOptions = {},
  ) {
    this.name = options.name ?? "Test Wallet";
    this.account =
      options.account ??
      getAddress(`0x${keccak256(toHex("gatequest/e2e/wallet")).slice(-40)}`);
    this.currentChain = options.chainId ?? network.chainId();
    this.knownChains = new Set([
      ETHEREUM,
      this.currentChain,
      ...(options.knownChains ?? []),
    ]);
    this.bindsToArrivalChain = options.bindsToArrivalChain ?? false;
    this.lookUp = options.lookUp ?? "network";
  }

  /** The user switches the wallet to another network, as they can while a prompt is open. */
  switchTo(chainId: number): void {
    this.knownChains.add(chainId);
    this.currentChain = chainId;
  }

  /**
   * The next transaction the user approves is signed for `chainId` and sent there, never reaching
   * this wallet's network, as a wallet that ignores a request's chainId does.
   */
  sendNextOn(chainId: number): void {
    this.sendsElsewhere = chainId;
  }

  /** The chain the wallet is on now. */
  get chainId(): number {
    return this.currentChain;
  }

  /** Announces the wallet on every page of `context` from its next navigation on. */
  async install(context: BrowserContext): Promise<void> {
    await context.exposeFunction(BINDING, (request: unknown) =>
      this.answer(request),
    );
    await context.addInitScript(announceWallet, {
      binding: BINDING,
      info: {
        uuid: `gatequest-e2e-${this.account.toLowerCase()}`,
        name: this.name,
        icon: ICON,
        rdns: "test.gatequest.wallet",
      },
    });
  }

  /** The user declines the next request for `method` in the wallet's prompt. */
  declineNext(method: string): void {
    this.declines.push(method);
  }

  /** Keeps the next request for `method` open, as a prompt the user has not answered yet. */
  hold(method: string): {
    arrived: Promise<WalletRequest>;
    release: () => void;
  } {
    let arrive: (request: WalletRequest) => void = () => undefined;
    let release: () => void = () => undefined;
    const arrived = new Promise<WalletRequest>((resolve) => {
      arrive = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.holds.push({ method, arrive, released });
    return { arrived, release };
  }

  /** The requests the page made for `method`, in order. */
  requestsFor(method: string): WalletRequest[] {
    return this.requests.filter((request) => request.method === method);
  }

  private async answer(raw: unknown): Promise<WalletAnswer> {
    if (!isRecord(raw) || typeof raw.method !== "string") {
      return { error: { code: -32600, message: "Invalid request" } };
    }
    const params = Array.isArray(raw.params) ? raw.params : [];
    const request: WalletRequest = { method: raw.method, params };
    this.requests.push(request);
    const arrivedOn = this.currentChain;
    const holdIndex = this.holds.findIndex(
      (hold) => hold.method === request.method,
    );
    const hold = this.holds[holdIndex];
    if (hold) {
      this.holds.splice(holdIndex, 1);
      hold.arrive(request);
      await hold.released;
    }
    const declineIndex = this.declines.indexOf(request.method);
    if (declineIndex >= 0) {
      this.declines.splice(declineIndex, 1);
      return decline("User rejected the request.");
    }
    return this.perform(request, arrivedOn);
  }

  /** Records a transaction as signed for `chainId`, which never reaches this wallet's network. */
  private sendElsewhere(
    transaction: Record<string, unknown>,
    chainId: number,
  ): WalletAnswer {
    this.sendsElsewhere = null;
    const hash = elsewhereHash(chainId, this.elsewhere.size);
    this.elsewhere.set(hash.toLowerCase(), {
      chainId,
      record: {
        hash,
        from: this.account.toLowerCase(),
        to: addressField(transaction, "to"),
        input: hexField(transaction, "data"),
        value: hexField(transaction, "value"),
        chainId: toHex(chainId),
      },
    });
    return { result: hash };
  }

  /** Sends a request on to the network, passing its error back as the page would get it. */
  private async forward(
    method: string,
    params: readonly unknown[],
  ): Promise<WalletAnswer> {
    try {
      return { result: await this.network.request(method, params) };
    } catch (error) {
      const code =
        isRecord(error) && typeof error.code === "number" ? error.code : -32603;
      const message =
        error instanceof Error ? error.message : "The network refused it.";
      return { error: { code, message } };
    }
  }

  private async perform(
    { method, params }: WalletRequest,
    arrivedOn: number,
  ): Promise<WalletAnswer> {
    const [first] = params;
    switch (method) {
      case "eth_requestAccounts":
      case "eth_accounts":
        return { result: [this.account.toLowerCase()] };
      case "eth_chainId":
        return { result: toHex(this.currentChain) };
      case "wallet_switchEthereumChain": {
        const target = chainIdOf(first);
        if (target === undefined) {
          return { error: { code: -32602, message: "Invalid chainId" } };
        }
        if (!this.knownChains.has(target)) {
          return {
            error: {
              code: 4902,
              message: `Unrecognized chain ID ${toHex(target)}. Try adding the chain using wallet_addEthereumChain first.`,
            },
          };
        }
        this.currentChain = target;
        return { result: null };
      }
      case "wallet_addEthereumChain": {
        const target = chainIdOf(first);
        if (target === undefined) {
          return { error: { code: -32602, message: "Invalid chainId" } };
        }
        this.knownChains.add(target);
        this.currentChain = target;
        return { result: null };
      }
      case "eth_sendTransaction": {
        if (!isRecord(first)) {
          return { error: { code: -32602, message: "Invalid transaction" } };
        }
        if (this.sendsElsewhere !== null) {
          return this.sendElsewhere(first, this.sendsElsewhere);
        }
        const signingChain = this.bindsToArrivalChain
          ? arrivedOn
          : this.currentChain;
        if (signingChain !== this.network.chainId()) {
          return {
            error: {
              code: -32603,
              message: `The wallet is on chain ${this.currentChain}, not on its network's ${this.network.chainId()}.`,
            },
          };
        }
        if (addressField(first, "from") !== this.account) {
          return {
            error: {
              code: 4100,
              message: "The requested account has not been authorized.",
            },
          };
        }
        return this.forward("eth_sendTransaction", [
          {
            from: this.account,
            to: addressField(first, "to"),
            data: hexField(first, "data"),
            value: hexField(first, "value"),
            gas: hexField(first, "gas"),
          },
        ]);
      }
      case "eth_getTransactionByHash": {
        if (!isHex(first) || first.length !== 66) {
          return { error: { code: -32602, message: "Invalid hash" } };
        }
        const signed = this.elsewhere.get(first.toLowerCase());
        if (signed !== undefined) return { result: signed.record };
        switch (this.lookUp) {
          case "never":
            return new Promise<WalletAnswer>(() => undefined);
          case "current-chain":
            return this.currentChain === this.network.chainId()
              ? this.forward(method, [first])
              : { result: null };
          default:
            return this.forward(method, [first]);
        }
      }
      default:
        return {
          error: {
            code: 4200,
            message: `The test wallet does not support ${method}.`,
          },
        };
    }
  }
}
