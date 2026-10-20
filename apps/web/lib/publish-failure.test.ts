import { TapeoutChainError } from "@gatequest/tapeout";
import { describe, expect, it } from "vitest";
import { publishFailure } from "./publish-failure";

describe("publishFailure", () => {
  it("says nothing was sent when no RPC answered a quote", () => {
    // #given
    const error = new TapeoutChainError("RPC_TIMEOUT", "timed out");
    // #when
    const failure = publishFailure(error, "quote");
    // #then
    expect(failure).toEqual({
      code: "RPC_TIMEOUT",
      message:
        "X Layer didn't answer in time, so GateQuest couldn't check this transaction. Nothing was sent. Check again in a moment.",
    });
  });

  it("keeps the chain's own explanation for a quote X Layer refused", () => {
    // #given
    const error = new TapeoutChainError("REF_NOT_CPU", "not a processor");
    // #when
    const failure = publishFailure(error, "quote");
    // #then
    expect(failure.message).toBe(
      "GateQuest couldn't check this transaction: That processor is not registered with TapeOut on X Layer, so its circuits can't be loaded or used in a REF. Nothing was sent.",
    );
  });

  it("tells the user not to send again when a sent transaction couldn't be checked", () => {
    // #given
    const error = new RangeError(
      "The quote was taken through X Layer, but these RPC endpoints are the local fork of X Layer's; confirm it where it was quoted.",
    );
    // #when
    const failure = publishFailure(error, "confirm");
    // #then
    expect(failure).toEqual({
      code: "INVALID_REQUEST",
      message:
        "Your wallet sent the transaction, but GateQuest couldn't check it: The quote was taken through X Layer, but these RPC endpoints are the local fork of X Layer's; confirm it where it was quoted. Don't send it again. Check again in a moment.",
    });
  });
});
