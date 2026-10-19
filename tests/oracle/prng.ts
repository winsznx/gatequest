/** Deterministic randomness for differential tests: every case replays from its seed. */
export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform integer in [min, max], both inclusive. */
  int(min: number, max: number): number;
  chance(probability: number): boolean;
  pick<T>(values: readonly T[]): T;
  shuffle<T>(values: readonly T[]): T[];
}

/** mulberry32: small, fast and fully determined by a 32-bit seed. */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const int = (min: number, max: number): number => {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new RangeError(`bad integer range [${min}, ${max}]`);
    }
    return min + Math.floor(next() * (max - min + 1));
  };

  return {
    next,
    int,
    chance: (probability) => next() < probability,
    pick<T>(values: readonly T[]): T {
      const value = values[int(0, values.length - 1)];
      if (value === undefined) throw new RangeError("pick from an empty list");
      return value;
    },
    shuffle<T>(values: readonly T[]): T[] {
      const result = [...values];
      for (let i = result.length - 1; i > 0; i--) {
        const j = int(0, i);
        const left = result[i];
        const right = result[j];
        if (left === undefined || right === undefined) {
          throw new RangeError(`shuffle index out of range: ${i}, ${j}`);
        }
        result[i] = right;
        result[j] = left;
      }
      return result;
    },
  };
}

/** A separate stream per case, so one failing case replays without running the ones before it. */
export function caseSeed(seed: number, caseIndex: number): number {
  return (
    (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^
      Math.imul(caseIndex + 1, 0xc2b2ae35)) >>>
    0
  );
}
