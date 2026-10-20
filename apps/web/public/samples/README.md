# Sample files

`/import` offers `gates-circuitdata.cv` as "Try the sample file". It is CircuitVerse data, not GateQuest's, and stays under CircuitVerse's MIT license.

| File | What it is |
|---|---|
| `gates-circuitdata.cv` | CircuitVerse's gates test fixture, re-serialized without whitespace. SHA-256 `f9dc5b8c17005b436cde7c20302399aef65039e7e438ee8d856a6b0d89896942`. |
| `LICENSE-CircuitVerse.txt` | The MIT license of the source repository, "Copyright (c) 2019 Satvik Ramaprasad". |

## Source

- Repository: [CircuitVerse/CircuitVerse](https://github.com/CircuitVerse/CircuitVerse), commit `6f725c5a924dc0b73527215eb5aa0618e45330e1` (master, 2026-09-27).
- Path: [`simulator/spec/circuits/gates-circuitdata.json`](https://github.com/CircuitVerse/CircuitVerse/blob/6f725c5a924dc0b73527215eb5aa0618e45330e1/simulator/spec/circuits/gates-circuitdata.json), SHA-256 `8dc7d6c8ad325960b3580146ab19af2adfe2f999425276491538ee47ac009032`.
- The `.cv` file is that JSON written back with `JSON.stringify(data)` (no whitespace, no trailing newline), the bytes CircuitVerse's legacy Export writes. The circuit data is unchanged.

This file is a byte-for-byte copy of `packages/circuitverse/src/fixtures/gates-circuitdata.cv`; `packages/circuitverse/src/fixtures/README.md` documents how that one was made. Check the copy with:

```sh
shasum -a 256 apps/web/public/samples/gates-circuitdata.cv packages/circuitverse/src/fixtures/gates-circuitdata.cv
```

## What is in it

One circuit, `Main`, with inputs `inp1` and `inp2`, outputs `out1` to `out7` and one each of AndGate, OrGate, NandGate, NotGate, XnorGate, XorGate and NorGate. The importer takes one or two outputs at a time. Picking `out6` (the XorGate) compiles to the same netlist bytes as TapeOut circuit #1 on processor `0x839bdD6fa7A66416A609A735e11DE5411B98574e` on X Layer, which `packages/circuitverse/src/fixtures/xlayer-xor-netlist.json` pins.
