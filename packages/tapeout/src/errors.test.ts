import { encodeAbiParameters } from "viem";
import { describe, expect, it } from "vitest";
import {
  decodeRevertReason,
  explainChainError,
  revertError,
  TapeoutChainError,
} from "./errors";
import type { Hex } from "./types";

function errorString(reason: string): Hex {
  return `0x08c379a0${encodeAbiParameters([{ type: "string" }], [reason]).slice(2)}`;
}

/** ERC1155InsufficientBalance(sender, balance 0, needed 4, tokenId 0), as the transistor burn reverts. */
const INSUFFICIENT_BALANCE: Hex = `0x03dee4c5${encodeAbiParameters(
  [
    { type: "address" },
    { type: "uint256" },
    { type: "uint256" },
    { type: "uint256" },
  ],
  ["0x000000000000000000000000000000000000dEaD", 0n, 4n, 0n],
).slice(2)}`;

describe("revertError", () => {
  it.each([
    { reason: "no circuit", code: "CIRCUIT_NOT_FOUND" },
    { reason: "has latch: use step", code: "STATEFUL_EVAL" },
    { reason: "REF: pin mismatch", code: "REF_PIN_MISMATCH" },
    { reason: "REF: target not a registered CPU", code: "REF_NOT_CPU" },
    { reason: "tapeout fee", code: "TAPEOUT_FEE" },
    { reason: "NAND: future signal", code: "NETLIST_REJECTED" },
    { reason: "Multicall3: call failed", code: "UNKNOWN" },
  ])("classifies the revert reason '$reason' as $code", ({ reason, code }) => {
    // #given revert data as rpc.xlayer.tech returns it (Error(string))
    const data = errorString(reason);
    // #when
    const error = revertError("eth_call", {
      data,
      message: `execution reverted: ${reason}`,
    });
    // #then
    expect({ code: error.code, revertReason: error.revertReason }).toEqual({
      code,
      revertReason: reason,
    });
  });

  it("classifies ERC1155InsufficientBalance as INSUFFICIENT_TRANSISTORS", () => {
    // #given / #when
    const error = revertError("eth_call", { data: INSUFFICIENT_BALANCE });
    // #then
    expect({ code: error.code, revertReason: error.revertReason }).toEqual({
      code: "INSUFFICIENT_TRANSISTORS",
      revertReason: "ERC1155InsufficientBalance",
    });
  });

  it("falls back to the node's message when there is no revert data", () => {
    // #given / #when
    const error = revertError("eth_call", {
      message: "execution reverted: no circuit",
    });
    // #then
    expect(error.code).toBe("CIRCUIT_NOT_FOUND");
  });

  it("decodes Panic(0x32), the truncated-record revert, as a rejected netlist", () => {
    // #given
    const panic: Hex = `0x4e487b71${encodeAbiParameters([{ type: "uint256" }], [0x32n]).slice(2)}`;
    // #when
    const error = revertError("eth_call", { data: panic });
    // #then
    expect({ code: error.code, revertReason: error.revertReason }).toEqual({
      code: "NETLIST_REJECTED",
      revertReason: "panic 0x32",
    });
  });

  it("leaves malformed Error(string) data undecoded instead of throwing", () => {
    // #given / #when / #then
    expect(decodeRevertReason("0x08c379a0deadbeef")).toBeUndefined();
  });
});

describe("explainChainError", () => {
  it.each<{ name: string; error: unknown; code: string; retryable: boolean }>([
    {
      name: "a viem revert carrying ERC1155InsufficientBalance data",
      error: Object.assign(
        new Error('The contract function "tapeout" reverted.'),
        {
          name: "ContractFunctionExecutionError",
          cause: Object.assign(new Error("reverted"), {
            name: "ContractFunctionRevertedError",
            raw: INSUFFICIENT_BALANCE,
          }),
        },
      ),
      code: "INSUFFICIENT_TRANSISTORS",
      retryable: false,
    },
    {
      name: "a viem revert with a reason",
      error: Object.assign(new Error("reverted"), {
        name: "ContractFunctionRevertedError",
        reason: "tapeout fee",
      }),
      code: "TAPEOUT_FEE",
      retryable: true,
    },
    {
      name: "an AbortSignal.timeout DOMException",
      error: new DOMException(
        "The operation was aborted due to timeout",
        "TimeoutError",
      ),
      code: "RPC_TIMEOUT",
      retryable: true,
    },
    {
      name: "an AbortController abort",
      error: new DOMException("This operation was aborted", "AbortError"),
      code: "ABORTED",
      retryable: true,
    },
    {
      name: "a revert reason only present in the message text",
      error: new Error(
        'The contract function "tapeout" reverted with the following reason:\nREF: pin mismatch',
      ),
      code: "REF_PIN_MISMATCH",
      retryable: false,
    },
    { name: "anything else", error: "boom", code: "UNKNOWN", retryable: true },
  ])("explains $name as $code", ({ error, code, retryable }) => {
    // #given / #when
    const explanation = explainChainError(error);
    // #then
    expect({
      code: explanation.code,
      retryable: explanation.retryable,
    }).toEqual({ code, retryable });
  });

  it.each<{ name: string; error: unknown }>([
    {
      name: "an EIP-1193 rejection (4001)",
      error: { code: 4001, message: "User rejected the request." },
    },
    {
      name: "a rejection MetaMask Mobile nests in data.originalError",
      error: {
        code: -32603,
        message: "Internal JSON-RPC error.",
        data: { originalError: { code: 4001 } },
      },
    },
    {
      name: "viem's UserRejectedRequestError inside a transaction error",
      error: Object.assign(new Error("Transaction failed"), {
        name: "TransactionExecutionError",
        cause: Object.assign(new Error("User rejected the request."), {
          name: "UserRejectedRequestError",
          code: 4001,
        }),
      }),
    },
    {
      name: "a wallet's insufficient-funds message",
      error: {
        code: -32000,
        message: "insufficient funds for gas * price + value",
      },
    },
    {
      name: "viem's ChainMismatchError",
      error: Object.assign(
        new Error(
          "The current chain of the wallet (id: 56) does not match the target chain for the transaction (id: 196 – X Layer).",
        ),
        { name: "ChainMismatchError" },
      ),
    },
    {
      name: "the wallet module's own WRONG_CHAIN",
      error: Object.assign(new Error("The wallet is on chain 56."), {
        name: "WalletError",
        code: "WRONG_CHAIN",
      }),
    },
  ])("gives $name no wallet verdict of its own: wallet failures are explainWalletError's", ({
    error,
  }) => {
    // #given / #when
    const explanation = explainChainError(error);
    // #then
    expect(explanation.code).toBe("UNKNOWN");
  });

  it("names the processor's reason when it rejects a netlist", () => {
    // #given
    const error = revertError("eth_call", {
      data: errorString("LATCH d out of range"),
    });
    // #when
    const explanation = explainChainError(error);
    // #then
    expect(explanation).toEqual({
      code: "NETLIST_REJECTED",
      message:
        'The processor rejected this netlist. Reason: "LATCH d out of range".',
      retryable: false,
    });
  });

  it("keeps the code a TapeoutChainError was created with", () => {
    // #given
    const error = new TapeoutChainError("WRONG_CHAIN", "chain 56");
    // #when
    const explanation = explainChainError(error);
    // #then
    expect(explanation).toEqual({
      code: "WRONG_CHAIN",
      message:
        "This RPC endpoint is not X Layer (chain 196), so its results are refused.",
      retryable: false,
    });
  });

  it("gives every code plain copy without leaking internals", () => {
    // #given one error per code
    const codes = [
      "RPC_TIMEOUT",
      "RPC_UNAVAILABLE",
      "RPC_ERROR",
      "WRONG_CHAIN",
      "CIRCUIT_NOT_FOUND",
      "STATEFUL_EVAL",
      "REF_PIN_MISMATCH",
      "REF_NOT_CPU",
      "TAPEOUT_FEE",
      "INSUFFICIENT_TRANSISTORS",
      "ABORTED",
      "NETLIST_REJECTED",
      "CLOSURE_TOO_LARGE",
      "EVAL_TOO_LARGE",
      "UNKNOWN",
    ] as const;
    // #when
    const messages = codes.map(
      (code) =>
        explainChainError(new TapeoutChainError(code, "internal detail"))
          .message,
    );
    // #then
    expect(
      messages.filter(
        (message) => message.length < 20 || message.includes("internal detail"),
      ),
    ).toEqual([]);
  });
});
