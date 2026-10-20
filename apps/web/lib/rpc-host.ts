import { X_LAYER } from "@gatequest/tapeout";
import { joinWords } from "./hints";

/** "rpc.xlayer.tech" from "https://rpc.xlayer.tech": the endpoint a chain read went to. */
export function rpcHost(url: string): string {
  // A string the browser can't parse as a URL still names the endpoint, so it is shown whole.
  return URL.canParse(url) ? new URL(url).host : url;
}

const ENDPOINTS: readonly string[] = X_LAYER.rpcUrls;

/**
 * The endpoints a read went to before `rpcUrl` answered it. The reader asks X_LAYER.rpcUrls
 * in order and moves to the next one only when an endpoint gives no answer, so every endpoint
 * before the one that answered was tried and gave none.
 */
export function endpointsBefore(rpcUrl: string): string[] {
  const index = ENDPOINTS.indexOf(rpcUrl);
  return index <= 0 ? [] : ENDPOINTS.slice(0, index).map(rpcHost);
}

/** "after rpc.xlayer.tech gave no answer", or null when the first endpoint answered. */
export function failoverNote(rpcUrl: string): string | null {
  const skipped = endpointsBefore(rpcUrl);
  return skipped.length === 0
    ? null
    : `after ${joinWords(skipped)} gave no answer`;
}
