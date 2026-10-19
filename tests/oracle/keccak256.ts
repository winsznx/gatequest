/**
 * Minimal Keccak-256 with the original padding Ethereum uses, so digests can
 * be checked without trusting the hashing library of the code under test.
 * node:crypto only offers NIST SHA3-256, which pads differently and yields
 * different digests. The round constants and rho/pi tables are derived from
 * their definitions instead of being transcribed.
 */

const LANE_MASK = (1n << 64n) - 1n;
const RATE_BYTES = 136;

const ROUND_CONSTANTS = deriveRoundConstants();
const { rotations: ROTATIONS, lanes: PI_LANES } = deriveRhoPi();

function deriveRoundConstants(): bigint[] {
  const constants: bigint[] = [];
  let lfsr = 1;
  for (let round = 0; round < 24; round++) {
    let constant = 0n;
    for (let j = 0; j < 7; j++) {
      if (lfsr & 1) constant ^= 1n << BigInt(2 ** j - 1);
      lfsr = ((lfsr << 1) ^ (lfsr & 0x80 ? 0x71 : 0)) & 0xff;
    }
    constants.push(constant);
  }
  return constants;
}

function deriveRhoPi(): { rotations: number[]; lanes: number[] } {
  const rotations: number[] = [];
  const lanes: number[] = [];
  let x = 1;
  let y = 0;
  for (let t = 0; t < 24; t++) {
    rotations.push((((t + 1) * (t + 2)) / 2) % 64);
    [x, y] = [y, (2 * x + 3 * y) % 5];
    lanes.push(x + 5 * y);
  }
  return { rotations, lanes };
}

function at<T>(values: ArrayLike<T>, index: number): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`index ${index} out of range`);
  return value;
}

function rotl(value: bigint, by: number): bigint {
  const shift = BigInt(by);
  return ((value << shift) | (value >> (64n - shift))) & LANE_MASK;
}

function permute(state: bigint[]): void {
  const parity: bigint[] = [0n, 0n, 0n, 0n, 0n];
  for (const roundConstant of ROUND_CONSTANTS) {
    for (let x = 0; x < 5; x++) {
      parity[x] =
        at(state, x) ^
        at(state, x + 5) ^
        at(state, x + 10) ^
        at(state, x + 15) ^
        at(state, x + 20);
    }
    for (let x = 0; x < 5; x++) {
      const d = at(parity, (x + 4) % 5) ^ rotl(at(parity, (x + 1) % 5), 1);
      for (let y = 0; y < 25; y += 5) state[y + x] = at(state, y + x) ^ d;
    }

    let carried = at(state, 1);
    for (let t = 0; t < 24; t++) {
      const target = at(PI_LANES, t);
      const displaced = at(state, target);
      state[target] = rotl(carried, at(ROTATIONS, t));
      carried = displaced;
    }

    for (let y = 0; y < 25; y += 5) {
      const row = state.slice(y, y + 5);
      for (let x = 0; x < 5; x++) {
        const masked = ~at(row, (x + 1) % 5) & LANE_MASK & at(row, (x + 2) % 5);
        state[y + x] = at(row, x) ^ masked;
      }
    }

    state[0] = at(state, 0) ^ roundConstant;
  }
}

export function keccak256(data: Uint8Array): `0x${string}` {
  const blocks = Math.floor(data.length / RATE_BYTES) + 1;
  const padded = new Uint8Array(blocks * RATE_BYTES);
  padded.set(data);
  padded[data.length] = 0x01;
  padded[padded.length - 1] = at(padded, padded.length - 1) | 0x80;

  const state = Array.from({ length: 25 }, () => 0n);
  for (let offset = 0; offset < padded.length; offset += RATE_BYTES) {
    for (let i = 0; i < RATE_BYTES / 8; i++) {
      let word = 0n;
      for (let b = 7; b >= 0; b--) {
        word = (word << 8n) | BigInt(at(padded, offset + 8 * i + b));
      }
      state[i] = at(state, i) ^ word;
    }
    permute(state);
  }

  let body = "";
  for (let i = 0; i < 4; i++) {
    let word = at(state, i);
    for (let b = 0; b < 8; b++) {
      body += Number(word & 0xffn)
        .toString(16)
        .padStart(2, "0");
      word >>= 8n;
    }
  }
  return `0x${body}`;
}
