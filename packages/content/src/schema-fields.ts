import { z } from "zod";
import { isHexBytes } from "./hex";

/**
 * Field schemas shared by the generated files' schemas. They are for tests and the pin scripts:
 * the app imports the generated JSON without parsing it, so zod stays out of its bundle.
 */

export const X_LAYER_CHAIN_ID = 196;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const DECIMAL_ID = /^[1-9][0-9]*$/;
const KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Processor names and symbols are free text chosen by their creators; anything longer is not a name. */
const MAX_NAME = 100;

export const address = z
  .templateLiteral(["0x", z.string()])
  .refine((value) => ADDRESS.test(value), "Expected a 20-byte hex address.");

export const hash = z
  .templateLiteral(["0x", z.string()])
  .refine((value) => HASH.test(value), "Expected a 32-byte hex hash.");

export const hexBytes = z
  .templateLiteral(["0x", z.string()])
  .refine(isHexBytes, "Expected 0x-prefixed hex with whole bytes.");

export const circuitId = z
  .string()
  .refine(
    (id) => DECIMAL_ID.test(id) && BigInt(id) < 2n ** 64n,
    "Expected a decimal u64 circuit id.",
  );

export const blockNumber = z.number().int().positive();

export const isoDate = z
  .string()
  .regex(ISO_DATE, "Expected a YYYY-MM-DD date.");

export const bit = z.literal([0, 1]);

export const kebabKey = z.string().regex(KEY, "Expected a kebab-case key.");

export const chainName = z
  .string()
  .min(1)
  .max(MAX_NAME)
  .refine(
    (name) => !hasControlCharacter(name),
    "Names must not contain control characters.",
  );

function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
