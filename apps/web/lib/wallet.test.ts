import { type Address, circuitsAbi, type Hex } from "@gatequest/tapeout";
import { encodeFunctionData, numberToHex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkSentTransaction,
  connectWallet,
  discoverWallets,
  type Eip1193Provider,
  ensureXLayer,
  explainWalletError,
  type PreparedTransaction,
  sendPreparedTransaction,
  sentCheckError,
  WalletError,
  type WalletErrorCode,
} from "./wallet";

const X_LAYER_ID = 196;
const BSC_ID = 56;
const BASE_ID = 8453;

/** Author A of the fork rehearsal (write-path-verification.md, check a-1). */
const ACCOUNT: Address = "0xDE0Dd3A349628b6337d6C42C653498ef24622455";
/** Another account the same wallet holds. */
const OTHER_ACCOUNT: Address = "0x000000000000000000000000000000000000dEaD";
/** CPU #0, where the rehearsed REF-only parent was taped out. */
const CPU_0: Address = "0x839bdD6fa7A66416A609A735e11DE5411B98574e";
/** Circuit #1's tapeout on X Layer (landscape-and-rules.md, section 7.3). */
const TX_HASH: Hex =
  "0x407402bee88c4663f64ea2c4c3184277c381f32546c4bceaabc8a31776b49210";

/** The rehearsed one-REF parent at TAPEOUT_FEE, with the gas rpc.xlayer.tech estimated for it. */
const TAPEOUT: PreparedTransaction = {
  chainId: 196,
  from: ACCOUNT,
  to: CPU_0,
  data: encodeFunctionData({
    abi: circuitsAbi,
    functionName: "tapeout",
    args: [
      "0x02839bdd6fa7a66416a609a735e11de5411b98574e00000000000000010201000002000003",
      2,
      1,
    ],
  }),
  value: 1_300_000_000_000_000n,
  gas: 234_704n,
};

const ADD_X_LAYER_PARAMS = [
  {
    chainId: "0xc4",
    chainName: "X Layer Mainnet",
    nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
    rpcUrls: [
      "https://rpc.xlayer.tech",
      "https://xlayerrpc.okx.com",
      "https://xlayer.drpc.org",
      "https://196.rpc.thirdweb.com",
    ],
    blockExplorerUrls: ["https://www.oklink.com/xlayer"],
  },
];

const WALLET_ONE = {
  uuid: "6c1f6d38-5e4b-4b8e-9d55-0d2a3c1e7f01",
  name: "Wallet One",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnLz4=",
  rdns: "com.example.one",
};
const WALLET_TWO = {
  uuid: "0b9e3a52-7d1c-4f2e-8a6b-5c4d3e2f1a02",
  name: "Wallet Two",
  icon: "data:image/png;base64,iVBORw0KGgo=",
  rdns: "com.example.two",
};

const COPY: Record<WalletErrorCode, string> = {
  USER_REJECTED: "You declined the request in your wallet. Nothing was sent.",
  WRONG_CHAIN:
    "Your wallet isn't on X Layer (chain 196). Switch it to X Layer, then try again. Nothing was sent.",
  NO_WALLET:
    "No wallet is connected. Install or unlock a browser wallet, connect it, then try again.",
  INSUFFICIENT_FUNDS:
    "Your wallet doesn't have enough OKB on X Layer for the fee plus gas. Add OKB on X Layer, then try again. Nothing was sent.",
  PENDING_REQUEST:
    "Your wallet already has a request waiting. Open your wallet, approve or dismiss it, then try again.",
  WRONG_ACCOUNT:
    "The account selected in your wallet isn't the one this transaction was prepared for. Select that account, or prepare the transaction again. Nothing was sent.",
  INVALID_TRANSACTION:
    "This transaction wasn't prepared correctly, so GateQuest didn't hand it to your wallet. Nothing was sent.",
  SENT_ON_OTHER_CHAIN:
    "Your wallet reports that it sent this transaction on another network, not X Layer. GateQuest looks for it on X Layer before it offers to send anything again.",
  SENT_ALTERED:
    "Your wallet reports that it sent a transaction that differs from the one GateQuest prepared. GateQuest looks for it on X Layer before it offers to send anything again.",
  UNKNOWN:
    "Your wallet reported a problem. Check its activity list before you try again, in case the request went through.",
};

interface WalletCall {
  method: string;
  params: unknown;
}

interface FakeWalletOptions {
  chainId: number;
  /** Chains it can switch to without wallet_addEthereumChain. */
  knownChains?: readonly number[];
  /** MetaMask switches to a chain right after adding it; other wallets may only add it. */
  switchesOnAdd?: boolean;
  /** Answers wallet_switchEthereumChain but stays on its chain. */
  ignoresSwitch?: boolean;
  /** What eth_requestAccounts and eth_accounts answer. */
  accounts?: unknown;
  txHash?: unknown;
  /** Moves to this chain while its signing prompt is open, and signs there, ignoring the chainId field. */
  switchesDuringPrompt?: number;
  /** Fields of the request it changes before signing, as a wallet that lets the user edit them can. */
  alters?: { to?: Address; data?: Hex; value?: Hex };
  /** Answers eth_getTransactionByHash with null, as a wallet whose node has not seen the transaction yet. */
  forgetsTransactions?: boolean;
  /** Never answers eth_getTransactionByHash, as a wallet whose node is stuck. */
  hangsOnLookup?: boolean;
  /** Leaves chainId out of the transactions it reports, as some wallets do. */
  omitsChainId?: boolean;
  /** Errors to reject with instead of answering, by method. */
  failures?: Readonly<Record<string, Error>>;
}

/** An EIP-1193 wallet that records every request and keeps its chain the way a real one does. */
class FakeWallet implements Eip1193Provider {
  readonly calls: WalletCall[] = [];
  chainId: number;
  /** Transactions it signed, as eth_getTransactionByHash returns them. */
  private readonly sent = new Map<string, Record<string, unknown>>();
  private readonly options: FakeWalletOptions;
  private readonly knownChains: Set<number>;

  constructor(options: FakeWalletOptions) {
    this.options = options;
    this.chainId = options.chainId;
    this.knownChains = new Set([
      options.chainId,
      ...(options.knownChains ?? []),
    ]);
  }

  methods(): string[] {
    return this.calls.map((call) => call.method);
  }

  async request(args: {
    readonly method: string;
    readonly params?: readonly unknown[] | object;
  }): Promise<unknown> {
    this.calls.push({ method: args.method, params: args.params });
    const failure = this.options.failures?.[args.method];
    if (failure !== undefined) throw failure;
    switch (args.method) {
      case "eth_chainId":
        return numberToHex(this.chainId);
      case "eth_requestAccounts":
      case "eth_accounts":
        return this.options.accounts ?? [ACCOUNT.toLowerCase()];
      case "wallet_switchEthereumChain":
        return this.switchTo(requestedChain(args.params));
      case "wallet_addEthereumChain":
        return this.add(requestedChain(args.params));
      case "eth_sendTransaction":
        return this.sign(args.params);
      case "eth_getTransactionByHash": {
        if (this.options.hangsOnLookup) return new Promise(() => undefined);
        const hash: unknown = Array.isArray(args.params)
          ? args.params[0]
          : undefined;
        return this.options.forgetsTransactions
          ? null
          : (this.sent.get(String(hash)) ?? null);
      }
      default:
        throw rpcError(4200, `The wallet does not support ${args.method}.`);
    }
  }

  private sign(params: unknown): unknown {
    if (this.options.switchesDuringPrompt !== undefined) {
      this.chainId = this.options.switchesDuringPrompt;
    }
    const request: unknown = Array.isArray(params) ? params[0] : undefined;
    if (typeof request !== "object" || request === null) {
      throw rpcError(-32602, "Invalid params.");
    }
    const fields = { ...request, ...this.options.alters };
    const hash = this.options.txHash ?? TX_HASH;
    this.sent.set(String(hash), {
      hash,
      from: "from" in fields ? fields.from : undefined,
      to: "to" in fields ? fields.to : undefined,
      input: "data" in fields ? fields.data : undefined,
      value: "value" in fields ? fields.value : undefined,
      ...(this.options.omitsChainId
        ? {}
        : { chainId: numberToHex(this.chainId) }),
    });
    return hash;
  }

  private switchTo(chain: number): null {
    if (!this.knownChains.has(chain)) {
      throw rpcError(4902, `Unrecognized chain ID "${numberToHex(chain)}".`);
    }
    if (!this.options.ignoresSwitch) this.chainId = chain;
    return null;
  }

  private add(chain: number): null {
    this.knownChains.add(chain);
    if (this.options.switchesOnAdd ?? true) this.chainId = chain;
    return null;
  }
}

function requestedChain(params: unknown): number {
  const first: unknown = Array.isArray(params) ? params[0] : undefined;
  if (
    typeof first === "object" &&
    first !== null &&
    "chainId" in first &&
    typeof first.chainId === "string"
  ) {
    return Number.parseInt(first.chainId, 16);
  }
  throw rpcError(-32602, "Invalid params.");
}

/** A ProviderRpcError, the shape EIP-1193 wallets reject with. */
function rpcError(code: number, message: string, data?: unknown): Error {
  return Object.assign(new Error(message), { code, data });
}

/** An error as viem names it, optionally wrapping another. */
function namedError(name: string, message: string, cause?: unknown): Error {
  return Object.assign(new Error(message, { cause }), { name });
}

/** A wallet extension: it answers each EIP-6963 request with `detail`, after `delayMs` if given. */
function installWallet(
  page: EventTarget,
  detail: { info: unknown; provider: unknown },
  delayMs?: number,
): void {
  page.addEventListener("eip6963:requestProvider", () => {
    const announce = (): void => {
      page.dispatchEvent(
        new CustomEvent("eip6963:announceProvider", {
          detail: Object.freeze({ ...detail }),
        }),
      );
    };
    if (delayMs === undefined) announce();
    else setTimeout(announce, delayMs);
  });
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected the promise to reject.");
}

describe("discoverWallets", () => {
  it("lists every wallet that answers the request, in the order they answer", async () => {
    // #given
    const page = new EventTarget();
    installWallet(page, {
      info: WALLET_ONE,
      provider: new FakeWallet({ chainId: X_LAYER_ID }),
    });
    installWallet(page, {
      info: WALLET_TWO,
      provider: new FakeWallet({ chainId: BSC_ID }),
    });
    // #when
    const wallets = await discoverWallets(page, 0);
    // #then
    expect(wallets.map((wallet) => wallet.name)).toEqual([
      "Wallet One",
      "Wallet Two",
    ]);
  });

  it("returns the announced info, icon included, with the wallet's own provider", async () => {
    // #given
    const page = new EventTarget();
    const provider = new FakeWallet({ chainId: X_LAYER_ID });
    installWallet(page, { info: WALLET_ONE, provider });
    // #when
    const wallets = await discoverWallets(page, 0);
    // #then
    expect(wallets).toEqual([{ ...WALLET_ONE, provider }]);
  });

  it("keeps only the first announcement of a uuid", async () => {
    // #given
    const page = new EventTarget();
    installWallet(page, {
      info: WALLET_ONE,
      provider: new FakeWallet({ chainId: X_LAYER_ID }),
    });
    installWallet(page, {
      info: { ...WALLET_TWO, uuid: WALLET_ONE.uuid },
      provider: new FakeWallet({ chainId: X_LAYER_ID }),
    });
    // #when
    const wallets = await discoverWallets(page, 0);
    // #then
    expect(wallets.map((wallet) => wallet.name)).toEqual(["Wallet One"]);
  });

  it("skips announcements that carry no usable wallet", async () => {
    // #given
    const page = new EventTarget();
    installWallet(page, {
      info: WALLET_ONE,
      provider: { request: "not a function" },
    });
    installWallet(page, {
      info: {
        ...WALLET_ONE,
        uuid: "f3e2d1c0-0000-4000-8000-000000000003",
        name: 7,
      },
      provider: new FakeWallet({ chainId: X_LAYER_ID }),
    });
    page.addEventListener("eip6963:requestProvider", () => {
      page.dispatchEvent(new Event("eip6963:announceProvider"));
    });
    installWallet(page, {
      info: WALLET_TWO,
      provider: new FakeWallet({ chainId: X_LAYER_ID }),
    });
    // #when
    const wallets = await discoverWallets(page, 0);
    // #then
    expect(wallets.map((wallet) => wallet.uuid)).toEqual([WALLET_TWO.uuid]);
  });

  it("falls back to window.ethereum when no wallet announces", async () => {
    // #given
    const injected = new FakeWallet({ chainId: X_LAYER_ID });
    const page = Object.assign(new EventTarget(), { ethereum: injected });
    // #when
    const wallets = await discoverWallets(page, 0);
    // #then
    expect(wallets).toEqual([
      {
        uuid: "window.ethereum",
        name: "Browser wallet",
        icon: null,
        rdns: null,
        provider: injected,
      },
    ]);
  });

  it("leaves window.ethereum out when a wallet announces", async () => {
    // #given
    const page = Object.assign(new EventTarget(), {
      ethereum: new FakeWallet({ chainId: X_LAYER_ID }),
    });
    installWallet(page, {
      info: WALLET_ONE,
      provider: new FakeWallet({ chainId: X_LAYER_ID }),
    });
    // #when
    const wallets = await discoverWallets(page, 0);
    // #then
    expect(wallets.map((wallet) => wallet.uuid)).toEqual([WALLET_ONE.uuid]);
  });

  it("finds nothing on a page without a wallet", async () => {
    // #given
    const page = Object.assign(new EventTarget(), { ethereum: undefined });
    // #when
    const wallets = await discoverWallets(page, 0);
    // #then
    expect(wallets).toEqual([]);
  });

  it("stops listening for announcements once it resolves", async () => {
    // #given
    const page = new EventTarget();
    const added = vi.spyOn(page, "addEventListener");
    const removed = vi.spyOn(page, "removeEventListener");
    // #when
    await discoverWallets(page, 0);
    // #then
    expect(removed.mock.calls).toEqual(added.mock.calls);
  });

  describe("timeout", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("waits for a wallet that answers before the timeout", async () => {
      // #given
      const page = new EventTarget();
      installWallet(
        page,
        { info: WALLET_ONE, provider: new FakeWallet({ chainId: X_LAYER_ID }) },
        100,
      );
      // #when
      const discovery = discoverWallets(page, 250);
      await vi.advanceTimersByTimeAsync(250);
      const wallets = await discovery;
      // #then
      expect(wallets.map((wallet) => wallet.uuid)).toEqual([WALLET_ONE.uuid]);
    });

    it("does not wait for a wallet that answers after the timeout", async () => {
      // #given
      const page = new EventTarget();
      installWallet(
        page,
        { info: WALLET_ONE, provider: new FakeWallet({ chainId: X_LAYER_ID }) },
        300,
      );
      // #when
      const discovery = discoverWallets(page, 250);
      await vi.advanceTimersByTimeAsync(300);
      const wallets = await discovery;
      // #then
      expect(wallets).toEqual([]);
    });
  });
});

describe("connectWallet", () => {
  it("returns the wallet's account with its EIP-55 checksum", async () => {
    // #given
    const wallet = new FakeWallet({
      chainId: X_LAYER_ID,
      accounts: [ACCOUNT.toLowerCase()],
    });
    // #when
    const account = await connectWallet(wallet);
    // #then
    expect(account).toBe(ACCOUNT);
  });

  it("returns an XKO-prefixed account as the same 0x address", async () => {
    // #given
    const wallet = new FakeWallet({
      chainId: X_LAYER_ID,
      accounts: [`XKO${ACCOUNT.slice(2).toLowerCase()}`],
    });
    // #when
    const account = await connectWallet(wallet);
    // #then
    expect(account).toBe(ACCOUNT);
  });

  it("returns the first account, the one selected in the wallet", async () => {
    // #given
    const wallet = new FakeWallet({
      chainId: X_LAYER_ID,
      accounts: [ACCOUNT, "0x000000000000000000000000000000000000dEaD"],
    });
    // #when
    const account = await connectWallet(wallet);
    // #then
    expect(account).toBe(ACCOUNT);
  });

  it("reports NO_WALLET when the wallet shares no account", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: X_LAYER_ID, accounts: [] });
    // #when / #then
    await expect(connectWallet(wallet)).rejects.toMatchObject({
      name: "WalletError",
      code: "NO_WALLET",
    });
  });

  it("refuses an account that is not an address", async () => {
    // #given
    const wallet = new FakeWallet({
      chainId: X_LAYER_ID,
      accounts: ["0x1234"],
    });
    // #when / #then
    await expect(connectWallet(wallet)).rejects.toMatchObject({
      name: "WalletError",
      code: "UNKNOWN",
    });
  });
});

describe("ensureXLayer", () => {
  it("asks nothing more of a wallet that is already on X Layer", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: X_LAYER_ID });
    // #when
    await ensureXLayer(wallet);
    // #then
    expect(wallet.methods()).toEqual(["eth_chainId"]);
  });

  it("switches a wallet on another chain to X Layer and checks it arrived", async () => {
    // #given
    const wallet = new FakeWallet({
      chainId: BSC_ID,
      knownChains: [X_LAYER_ID],
    });
    // #when
    await ensureXLayer(wallet);
    // #then
    expect(wallet.calls).toEqual([
      { method: "eth_chainId", params: undefined },
      { method: "wallet_switchEthereumChain", params: [{ chainId: "0xc4" }] },
      { method: "eth_chainId", params: undefined },
    ]);
  });

  it("adds X Layer with the documented parameters when the wallet doesn't know it (4902)", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: BSC_ID });
    // #when
    await ensureXLayer(wallet);
    // #then
    expect(
      wallet.calls.find((call) => call.method === "wallet_addEthereumChain")
        ?.params,
    ).toEqual(ADD_X_LAYER_PARAMS);
  });

  it("resolves when the wallet is on X Layer after adding it", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: BSC_ID });
    // #when / #then
    await expect(ensureXLayer(wallet)).resolves.toBeUndefined();
  });

  it("adds X Layer when MetaMask Mobile nests 4902 in data.originalError", async () => {
    // #given
    const wallet = new FakeWallet({
      chainId: BSC_ID,
      failures: {
        wallet_switchEthereumChain: rpcError(
          -32603,
          "Internal JSON-RPC error.",
          {
            originalError: { code: 4902, message: "Unrecognized chain ID." },
          },
        ),
      },
    });
    // #when
    await ensureXLayer(wallet);
    // #then
    expect(wallet.methods()).toEqual([
      "eth_chainId",
      "wallet_switchEthereumChain",
      "wallet_addEthereumChain",
      "eth_chainId",
    ]);
  });

  it("refuses with WRONG_CHAIN when the wallet stays on another chain after switching", async () => {
    // #given
    const wallet = new FakeWallet({
      chainId: BSC_ID,
      knownChains: [X_LAYER_ID],
      ignoresSwitch: true,
    });
    // #when / #then
    await expect(ensureXLayer(wallet)).rejects.toMatchObject({
      name: "WalletError",
      code: "WRONG_CHAIN",
    });
  });

  it("refuses with WRONG_CHAIN when the wallet adds X Layer but stays on another chain", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: BSC_ID, switchesOnAdd: false });
    // #when / #then
    await expect(ensureXLayer(wallet)).rejects.toMatchObject({
      name: "WalletError",
      code: "WRONG_CHAIN",
    });
  });

  it("passes a declined switch on unchanged and does not add the chain", async () => {
    // #given
    const declined = rpcError(4001, "User rejected the request.");
    const wallet = new FakeWallet({
      chainId: BSC_ID,
      failures: { wallet_switchEthereumChain: declined },
    });
    // #when
    const error = await rejectionOf(ensureXLayer(wallet));
    // #then
    expect({ error, methods: wallet.methods() }).toEqual({
      error: declined,
      methods: ["eth_chainId", "wallet_switchEthereumChain"],
    });
  });

  it("reports a wallet that cannot switch chains as WRONG_CHAIN", async () => {
    // #given
    const wallet = new FakeWallet({
      chainId: BSC_ID,
      failures: {
        wallet_switchEthereumChain: rpcError(
          4200,
          "The wallet does not support wallet_switchEthereumChain.",
        ),
      },
    });
    // #when / #then
    await expect(ensureXLayer(wallet)).rejects.toMatchObject({
      name: "WalletError",
      code: "WRONG_CHAIN",
    });
  });
});

describe("sendPreparedTransaction", () => {
  it("asks the wallet to send the prepared call with hex value and gas", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: X_LAYER_ID });
    // #when
    await sendPreparedTransaction(wallet, TAPEOUT);
    // #then
    expect(
      wallet.calls.find((call) => call.method === "eth_sendTransaction"),
    ).toEqual({
      method: "eth_sendTransaction",
      params: [
        {
          from: ACCOUNT,
          to: CPU_0,
          data: TAPEOUT.data,
          value: "0x49e57d6354000",
          gas: "0x394d0",
          chainId: "0xc4",
        },
      ],
    });
  });

  it("returns the hash the wallet answers with", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: X_LAYER_ID });
    // #when
    const hash = await sendPreparedTransaction(wallet, TAPEOUT);
    // #then
    expect(hash).toBe(TX_HASH);
  });

  it("checks the chain and the selected account before the prompt, and asks nothing after it", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: X_LAYER_ID });
    // #when
    await sendPreparedTransaction(wallet, TAPEOUT);
    // #then
    expect(wallet.methods()).toEqual([
      "eth_chainId",
      "eth_accounts",
      "eth_sendTransaction",
    ]);
  });

  it("refuses with WRONG_CHAIN when the wallet left X Layer after ensureXLayer", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: X_LAYER_ID });
    await ensureXLayer(wallet);
    wallet.chainId = BSC_ID;
    // #when / #then
    await expect(
      sendPreparedTransaction(wallet, TAPEOUT),
    ).rejects.toMatchObject({ name: "WalletError", code: "WRONG_CHAIN" });
  });

  it("never asks a wallet on another chain to sign", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: BSC_ID });
    // #when
    const error = await rejectionOf(sendPreparedTransaction(wallet, TAPEOUT));
    // #then
    expect({
      code: explainWalletError(error).code,
      methods: wallet.methods(),
    }).toEqual({ code: "WRONG_CHAIN", methods: ["eth_chainId"] });
  });

  it("refuses to sign from an account other than the one the transaction was prepared for", async () => {
    // #given a wallet whose selected account changed after the quote
    const wallet = new FakeWallet({
      chainId: X_LAYER_ID,
      accounts: [OTHER_ACCOUNT, ACCOUNT],
    });
    // #when
    const error = await rejectionOf(sendPreparedTransaction(wallet, TAPEOUT));
    // #then
    expect({
      code: explainWalletError(error).code,
      prompted: wallet.methods().includes("eth_sendTransaction"),
    }).toEqual({ code: "WRONG_ACCOUNT", prompted: false });
  });

  it("refuses to sign when the wallet shares no account", async () => {
    // #given a locked wallet
    const wallet = new FakeWallet({ chainId: X_LAYER_ID, accounts: [] });
    // #when
    const error = await rejectionOf(sendPreparedTransaction(wallet, TAPEOUT));
    // #then
    expect({
      code: explainWalletError(error).code,
      prompted: wallet.methods().includes("eth_sendTransaction"),
    }).toEqual({ code: "NO_WALLET", prompted: false });
  });

  it("refuses a recipient that is not an address before asking the wallet anything", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: X_LAYER_ID });
    // #when
    await rejectionOf(
      sendPreparedTransaction(wallet, { ...TAPEOUT, to: "0x" }),
    );
    // #then
    expect(wallet.calls).toEqual([]);
  });

  it("says nothing was sent when the prepared transaction is malformed", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: X_LAYER_ID });
    // #when
    const error = await rejectionOf(
      sendPreparedTransaction(wallet, { ...TAPEOUT, to: "0x" }),
    );
    // #then
    expect(explainWalletError(error)).toEqual({
      code: "INVALID_TRANSACTION",
      message: COPY.INVALID_TRANSACTION,
    });
  });

  it("reports UNKNOWN when the wallet answers without a transaction hash", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: X_LAYER_ID, txHash: "0x1234" });
    // #when / #then
    await expect(
      sendPreparedTransaction(wallet, TAPEOUT),
    ).rejects.toMatchObject({ name: "WalletError", code: "UNKNOWN" });
  });

  it("returns the hash of a transaction the wallet signed on another chain, which checkSentTransaction then reports", async () => {
    // #given a wallet the user switched to Base while it asked for the signature
    const wallet = new FakeWallet({
      chainId: X_LAYER_ID,
      switchesDuringPrompt: BASE_ID,
    });
    // #when
    const hash = await sendPreparedTransaction(wallet, TAPEOUT);
    // #then
    expect(hash).toBe(TX_HASH);
  });
});

describe("checkSentTransaction", () => {
  it("reports a transaction whose own record names another chain, with its hash", async () => {
    // #given a wallet the user switched to Base while it asked for the signature
    const wallet = new FakeWallet({
      chainId: X_LAYER_ID,
      switchesDuringPrompt: BASE_ID,
    });
    const hash = await sendPreparedTransaction(wallet, TAPEOUT);
    // #when
    const check = await checkSentTransaction(wallet, hash, TAPEOUT);
    // #then
    expect({ check, error: sentCheckError(check, hash) }).toMatchObject({
      check: { kind: "other-chain", chainId: BASE_ID },
      error: { code: "SENT_ON_OTHER_CHAIN", txHash: TX_HASH, chainId: BASE_ID },
    });
  });

  it("ignores the chain the wallet is on now when its record names X Layer", async () => {
    // #given a wallet that signed on X Layer, then was switched to Ethereum
    const wallet = new FakeWallet({ chainId: X_LAYER_ID });
    const hash = await sendPreparedTransaction(wallet, TAPEOUT);
    wallet.chainId = 1;
    // #when
    const check = await checkSentTransaction(wallet, hash, TAPEOUT);
    // #then
    expect(check).toEqual({ kind: "as-prepared" });
  });

  it("leaves it to X Layer when the wallet can't look the transaction up, whatever chain it is on now", async () => {
    // #given a wallet that looks hashes up on the chain it is on now, which the user changed
    const wallet = new FakeWallet({
      chainId: X_LAYER_ID,
      forgetsTransactions: true,
    });
    const hash = await sendPreparedTransaction(wallet, TAPEOUT);
    wallet.chainId = 1;
    // #when
    const check = await checkSentTransaction(wallet, hash, TAPEOUT);
    // #then
    expect({ check, error: sentCheckError(check, hash) }).toEqual({
      check: { kind: "unknown" },
      error: null,
    });
  });

  it("treats a wallet that doesn't answer in time as not knowing", async () => {
    // #given
    const wallet = new FakeWallet({
      chainId: X_LAYER_ID,
      hangsOnLookup: true,
    });
    const hash = await sendPreparedTransaction(wallet, TAPEOUT);
    // #when
    const check = await checkSentTransaction(wallet, hash, TAPEOUT, 20);
    // #then
    expect(check).toEqual({ kind: "unknown" });
  });

  it("treats a wallet that refuses the lookup as not knowing", async () => {
    // #given
    const wallet = new FakeWallet({
      chainId: X_LAYER_ID,
      failures: {
        eth_getTransactionByHash: rpcError(4200, "Method not supported."),
      },
    });
    // #when
    const check = await checkSentTransaction(wallet, TX_HASH, TAPEOUT);
    // #then
    expect(check).toEqual({ kind: "unknown" });
  });

  it("reports a transaction the wallet changed before sending it, with its hash", async () => {
    // #given a wallet that sends no value
    const wallet = new FakeWallet({
      chainId: X_LAYER_ID,
      alters: { value: "0x0" },
    });
    const hash = await sendPreparedTransaction(wallet, TAPEOUT);
    // #when
    const check = await checkSentTransaction(wallet, hash, TAPEOUT);
    // #then
    expect({ check, error: sentCheckError(check, hash) }).toMatchObject({
      check: { kind: "altered", fields: ["value"] },
      error: { code: "SENT_ALTERED", txHash: TX_HASH },
    });
  });

  it("calls a record without a chain id unknown, not as prepared", async () => {
    // #given
    const wallet = new FakeWallet({ chainId: X_LAYER_ID, omitsChainId: true });
    const hash = await sendPreparedTransaction(wallet, TAPEOUT);
    // #when
    const check = await checkSentTransaction(wallet, hash, TAPEOUT);
    // #then
    expect(check).toEqual({ kind: "unknown" });
  });
});

describe("explainWalletError", () => {
  it.each<{ name: string; error: unknown; code: WalletErrorCode }>([
    {
      name: "an EIP-1193 rejection (4001)",
      error: rpcError(4001, "User rejected the request."),
      code: "USER_REJECTED",
    },
    {
      name: "viem's UserRejectedRequestError inside a transaction error",
      error: namedError(
        "TransactionExecutionError",
        "Transaction failed.",
        namedError("UserRejectedRequestError", "Request was rejected."),
      ),
      code: "USER_REJECTED",
    },
    {
      name: "a rejection MetaMask Mobile nests in data.originalError",
      error: rpcError(-32603, "Internal JSON-RPC error.", {
        originalError: { code: 4001 },
      }),
      code: "USER_REJECTED",
    },
    {
      name: "a rejection known only by its message",
      error: new Error(
        "MetaMask Tx Signature: User denied transaction signature.",
      ),
      code: "USER_REJECTED",
    },
    {
      name: "a code that contradicts the message",
      error: rpcError(4001, "insufficient funds for gas * price + value"),
      code: "USER_REJECTED",
    },
    {
      name: "a request already waiting in the wallet (-32002)",
      error: rpcError(
        -32002,
        "Request of type 'wallet_requestPermissions' already pending for origin https://gatequest.example. Please wait.",
      ),
      code: "PENDING_REQUEST",
    },
    {
      name: "a waiting request known only by its message",
      error: new Error(
        "Request of type 'eth_requestAccounts' already pending for origin https://gatequest.example. Please wait.",
      ),
      code: "PENDING_REQUEST",
    },
    {
      name: "the node's insufficient-funds error",
      error: rpcError(
        -32000,
        "insufficient funds for gas * price + value: have 0 want 1300000000000000",
      ),
      code: "INSUFFICIENT_FUNDS",
    },
    {
      name: "MetaMask's internal error wrapping the node's insufficient-funds error",
      error: rpcError(-32603, "Internal JSON-RPC error.", {
        code: -32000,
        message: "insufficient funds for gas * price + value",
      }),
      code: "INSUFFICIENT_FUNDS",
    },
    {
      name: "viem's InsufficientFundsError",
      error: namedError(
        "InsufficientFundsError",
        "The total cost (gas * gas fee + value) of executing this transaction exceeds the balance of the account.",
      ),
      code: "INSUFFICIENT_FUNDS",
    },
    {
      name: "this module's chain refusal",
      error: new WalletError("WRONG_CHAIN", "The wallet is on chain 56."),
      code: "WRONG_CHAIN",
    },
    {
      name: "a wallet not connected to the requested chain (4901)",
      error: rpcError(
        4901,
        "The Provider is not connected to the requested chain.",
      ),
      code: "WRONG_CHAIN",
    },
    {
      name: "a wallet that doesn't know the chain (4902)",
      error: rpcError(4902, 'Unrecognized chain ID "0xc4".'),
      code: "WRONG_CHAIN",
    },
    {
      name: "viem's ChainMismatchError",
      error: namedError(
        "ChainMismatchError",
        "The current chain of the wallet (id: 56) does not match the target chain for the transaction (id: 196 – X Layer).",
      ),
      code: "WRONG_CHAIN",
    },
    {
      name: "this module's missing account",
      error: new WalletError("NO_WALLET", "The wallet shared no account."),
      code: "NO_WALLET",
    },
    {
      name: "an account the site may not use yet (4100)",
      error: rpcError(
        4100,
        "The requested account and/or method has not been authorized by the user.",
      ),
      code: "NO_WALLET",
    },
    {
      name: "this module's account refusal",
      error: new WalletError(
        "WRONG_ACCOUNT",
        "The wallet's selected account is not the prepared sender.",
      ),
      code: "WRONG_ACCOUNT",
    },
    {
      name: "this module's refusal of a malformed transaction",
      error: new WalletError("INVALID_TRANSACTION", "to is not an address."),
      code: "INVALID_TRANSACTION",
    },
    {
      name: "a transaction this module found on another chain",
      error: new WalletError("SENT_ON_OTHER_CHAIN", "Sent on chain 8453.", {
        txHash: TX_HASH,
        chainId: BASE_ID,
      }),
      code: "SENT_ON_OTHER_CHAIN",
    },
    {
      name: "a transaction this module found changed",
      error: new WalletError("SENT_ALTERED", "Its value differs.", {
        txHash: TX_HASH,
      }),
      code: "SENT_ALTERED",
    },
    {
      name: "this module's unreadable wallet answer",
      error: new WalletError("UNKNOWN", "The wallet answered with a number."),
      code: "UNKNOWN",
    },
    {
      name: "a bare internal error",
      error: rpcError(-32603, "Internal JSON-RPC error."),
      code: "UNKNOWN",
    },
    { name: "a thrown string", error: "boom", code: "UNKNOWN" },
    { name: "nothing at all", error: undefined, code: "UNKNOWN" },
  ])("explains $name as $code", ({ error, code }) => {
    // #given / #when
    const explanation = explainWalletError(error);
    // #then
    expect(explanation).toEqual({ code, message: COPY[code] });
  });
});
