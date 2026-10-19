/**
 * Keeps the "0x" prefix plus the first and last digits:
 * 0x839bdD6fa7A66416A609A735e11DE5411B98574e becomes 0x839b…574e.
 * Values short enough to read whole are returned unchanged.
 */
export function truncateMiddle(value: string, head = 4, tail = 4): string {
  const prefix = value.startsWith("0x") ? "0x" : "";
  const digits = value.slice(prefix.length);
  if (digits.length <= head + tail + 1) return value;
  return `${prefix}${digits.slice(0, head)}…${digits.slice(-tail)}`;
}
