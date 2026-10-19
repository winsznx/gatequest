export type LogicErrorCode =
  | "CONNECT_REFUSED"
  | "DUPLICATE_ID"
  | "UNKNOWN_NODE"
  | "UNKNOWN_WIRE"
  | "TOO_LARGE"
  | "INVARIANT";

/**
 * Thrown when an editor command is refused or an input is too large to process.
 * The message is human copy the editor can show as is.
 */
export class LogicError extends Error {
  override readonly name = "LogicError";
  readonly code: LogicErrorCode;

  constructor(code: LogicErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
