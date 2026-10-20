import { revertError, TapeoutChainError } from "./errors";
import type { Hex, RpcAttempt, RpcAttemptOutcome } from "./types";

export interface RpcCallOptions {
  signal?: AbortSignal;
  /** Timeout of each attempt, in milliseconds. */
  timeoutMs: number;
  /** Told about every attempt that was sent, once it ends. A request cancelled before it was sent is not one. */
  onAttempt?: (attempt: RpcAttempt) => void;
}

/** Attempts per endpoint for a request the endpoint turns away as overloaded. */
const MAX_ATTEMPTS = 3;
/** Pause before the second attempt; it doubles before each later one. */
const RETRY_DELAY_MS = 250;
/**
 * Statuses that mean "busy, ask again": rpc.xlayer.tech answered 502 and 504 now and then on
 * 2026-10-18, and public endpoints rate-limit with 429.
 */
const OVERLOADED_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504]);
/** rpc.xlayer.tech throttles with HTTP 200 and this JSON-RPC error, "over rate limit". */
const RATE_LIMITED_CODE = -32016;

const HEX_DATA = /^0x(?:[0-9a-fA-F]{2})*$/;

let nextRequestId = 1;

type Attempt =
  | { ok: true; result: unknown }
  | {
      ok: false;
      error: TapeoutChainError;
      outcome: Exclude<RpcAttemptOutcome, "answered">;
    };

/**
 * Sends one JSON-RPC request to one endpoint. Each attempt has its own timeout and the caller's
 * AbortSignal, so a stale read can be cancelled without affecting others. While the endpoint
 * answers that it is overloaded, the request is sent again after a pause that doubles each time,
 * up to MAX_ATTEMPTS attempts. Every failure is a TapeoutChainError: ABORTED, RPC_TIMEOUT,
 * RPC_UNAVAILABLE (unreachable, HTTP 429 or 5xx, rate-limited), RPC_ERROR, or a classified revert.
 */
export async function rpcRequest(
  url: string,
  method: string,
  params: readonly unknown[],
  options: RpcCallOptions,
): Promise<unknown> {
  for (let attempt = 1; ; attempt += 1) {
    const outcome = await attemptRequest(url, method, params, options);
    if (outcome.ok) return outcome.result;
    if (outcome.outcome !== "overloaded" || attempt >= MAX_ATTEMPTS) {
      throw outcome.error;
    }
    await pause(RETRY_DELAY_MS * 2 ** (attempt - 1), method, options.signal);
  }
}

/** True when an endpoint gave no answer (unreachable, too slow or overloaded), so another one may. */
export function isEndpointFailure(error: unknown): boolean {
  return (
    error instanceof TapeoutChainError &&
    (error.code === "RPC_UNAVAILABLE" || error.code === "RPC_TIMEOUT")
  );
}

/** One attempt, timed and reported to options.onAttempt once it ends. */
async function attemptRequest(
  url: string,
  method: string,
  params: readonly unknown[],
  options: RpcCallOptions,
): Promise<Attempt> {
  const { signal } = options;
  if (signal?.aborted) {
    return failed(
      new TapeoutChainError(
        "ABORTED",
        `${method} was cancelled before it was sent`,
        { cause: signal.reason },
      ),
      "aborted",
    );
  }
  const started = performance.now();
  const attempt = await sendRequest(url, method, params, options);
  options.onAttempt?.({
    url,
    outcome: attempt.ok ? "answered" : attempt.outcome,
    ms: performance.now() - started,
  });
  return attempt;
}

async function sendRequest(
  url: string,
  method: string,
  params: readonly unknown[],
  { signal, timeoutMs }: RpcCallOptions,
): Promise<Attempt> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const transportFailure = (cause: unknown): Attempt => {
    if (signal?.aborted) {
      return failed(
        new TapeoutChainError("ABORTED", `${method} was cancelled`, {
          cause,
        }),
        "aborted",
      );
    }
    if (timeout.aborted) {
      return failed(
        new TapeoutChainError(
          "RPC_TIMEOUT",
          `${method} got no answer from ${url} within ${timeoutMs} ms`,
          {
            cause,
          },
        ),
        "timeout",
      );
    }
    return failed(
      new TapeoutChainError(
        "RPC_UNAVAILABLE",
        `${method} could not reach ${url}: ${describe(cause)}`,
        { cause },
      ),
      "unavailable",
    );
  };

  let response: Response;
  let body: string;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextRequestId++,
        method,
        params,
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    body = await response.text();
  } catch (cause) {
    return transportFailure(cause);
  }

  if (!response.ok) {
    const overloaded = OVERLOADED_STATUSES.has(response.status);
    const unavailable = overloaded || response.status >= 500;
    return failed(
      new TapeoutChainError(
        unavailable ? "RPC_UNAVAILABLE" : "RPC_ERROR",
        `${method} got HTTP ${response.status} from ${url}: ${snippet(body)}`,
      ),
      overloaded ? "overloaded" : unavailable ? "unavailable" : "error",
    );
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch (cause) {
    return failed(
      new TapeoutChainError(
        "RPC_ERROR",
        `${method} got a response from ${url} that is not JSON: ${snippet(body)}`,
        {
          cause,
        },
      ),
      "error",
    );
  }
  return readResult(method, url, payload);
}

/** The result of a JSON-RPC response, or the classified error it carries. */
function readResult(method: string, url: string, payload: unknown): Attempt {
  if (!isRecord(payload)) {
    return failed(
      new TapeoutChainError(
        "RPC_ERROR",
        `${method} got a response that is not a JSON-RPC object`,
      ),
      "error",
    );
  }
  const { error } = payload;
  if (error !== undefined && error !== null) {
    const details = isRecord(error) ? error : {};
    const message =
      typeof details.message === "string"
        ? details.message
        : JSON.stringify(error);
    if (details.code === RATE_LIMITED_CODE) {
      return failed(
        new TapeoutChainError(
          "RPC_UNAVAILABLE",
          `${method} was rate-limited by ${url}: ${message}`,
          { cause: error },
        ),
        "overloaded",
      );
    }
    const data = isHexData(details.data) ? details.data : undefined;
    if ((data !== undefined && data !== "0x") || /revert/i.test(message)) {
      return failed(revertError(method, { data, message }, error), "reverted");
    }
    return failed(
      new TapeoutChainError(
        "RPC_ERROR",
        `${method} failed: ${message} (code ${String(details.code)})`,
        {
          cause: error,
        },
      ),
      "error",
    );
  }
  if (!("result" in payload)) {
    return failed(
      new TapeoutChainError(
        "RPC_ERROR",
        `${method} got a response with neither result nor error`,
      ),
      "error",
    );
  }
  return { ok: true, result: payload.result };
}

function failed(
  error: TapeoutChainError,
  outcome: Exclude<RpcAttemptOutcome, "answered">,
): Attempt {
  return { ok: false, error, outcome };
}

/** Waits `ms`, or rejects with ABORTED as soon as the caller's signal fires. */
export function pause(
  ms: number,
  method: string,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const aborted = (): TapeoutChainError =>
      new TapeoutChainError(
        "ABORTED",
        `${method} was cancelled while waiting to be sent again`,
        { cause: signal?.reason },
      );
    if (signal?.aborted) {
      reject(aborted());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(aborted());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function describe(cause: unknown): string {
  if (cause instanceof Error) {
    const inner =
      cause.cause instanceof Error ? ` (${cause.cause.message})` : "";
    return `${cause.message}${inner}`;
  }
  return String(cause);
}

function snippet(body: string): string {
  const text = body
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 160 ? `${text.slice(0, 160)}…` : text || "(empty body)";
}

export function isHexData(value: unknown): value is Hex {
  return typeof value === "string" && HEX_DATA.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
