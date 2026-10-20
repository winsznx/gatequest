# Fixtures

Test data for the CircuitVerse importer. The circuit and testbench files are byte-for-byte copies of CircuitVerse's own simulator test fixtures. The other files are GateQuest output and are marked as such below.

## Sources and license

| Repository | Commit | License |
|---|---|---|
| [CircuitVerse/CircuitVerse](https://github.com/CircuitVerse/CircuitVerse) | `6f725c5a924dc0b73527215eb5aa0618e45330e1` (master, 2026-09-27) | MIT, "Copyright (c) 2019 Satvik Ramaprasad", copied to `LICENSE-CircuitVerse.txt` |
| [CircuitVerse/cv-frontend-vue](https://github.com/CircuitVerse/cv-frontend-vue) | `009b690c6db86a3c1e04aa2a0e855ccc8c373fce` (main, 2026-10-17) | MIT, "Copyright (c) 2023 Satvik Ramaprasad", copied to `LICENSE-cv-frontend-vue.txt` |

The same circuit and testbench files, with identical SHA-256, are also in cv-frontend-vue under `src/`, `v0/src/` and `v1/src/simulator/spec/`. The links below point at CircuitVerse/CircuitVerse.

Check the copies with `shasum -a 256 packages/circuitverse/src/fixtures/*.json packages/circuitverse/src/fixtures/*.cv`.

## CircuitVerse fixtures (MIT)

| File | Upstream path at `6f725c5` | Added in | SHA-256 |
|---|---|---|---|
| `gates-circuitdata.json` | [`simulator/spec/circuits/gates-circuitdata.json`](https://github.com/CircuitVerse/CircuitVerse/blob/6f725c5a924dc0b73527215eb5aa0618e45330e1/simulator/spec/circuits/gates-circuitdata.json) | `3729b54d5b7fae6bacab1a88cec62e4c780ed650` (#3162) | `8dc7d6c8ad325960b3580146ab19af2adfe2f999425276491538ee47ac009032` |
| `gates-testdata.json` | [`simulator/spec/testData/gates-testdata.json`](https://github.com/CircuitVerse/CircuitVerse/blob/6f725c5a924dc0b73527215eb5aa0618e45330e1/simulator/spec/testData/gates-testdata.json) | `3729b54d5b7fae6bacab1a88cec62e4c780ed650` (#3162) | `f4d93ed49b3c93984ee5018ddc1b5cc690bd9a6da89da9bad5ea336abe26afe8` |
| `subCircuit-circuitdata.json` | [`simulator/spec/circuits/subCircuit-circuitdata.json`](https://github.com/CircuitVerse/CircuitVerse/blob/6f725c5a924dc0b73527215eb5aa0618e45330e1/simulator/spec/circuits/subCircuit-circuitdata.json) | `f4f391a6fb81ff0ed20a206dfb9e5bb634773c39` (#3212) | `912a6fdce3590efe5eb4de082b55d1fd462dee349ccb6cca07971b0b2bdeb2cb` |
| `sequential-circuitdata.json` | [`simulator/spec/circuits/sequential-circuitdata.json`](https://github.com/CircuitVerse/CircuitVerse/blob/6f725c5a924dc0b73527215eb5aa0618e45330e1/simulator/spec/circuits/sequential-circuitdata.json) | `ad60ad74347e32f00f91b419b744aa6bcb3d5036` (#3193) | `afbb649aff9f1ae319bac2bcea22d435e7e9166a3dd5c9f84c1712cad45a05ca` |
| `misc-circuitdata.json` | [`simulator/spec/circuits/misc-circuitdata.json`](https://github.com/CircuitVerse/CircuitVerse/blob/6f725c5a924dc0b73527215eb5aa0618e45330e1/simulator/spec/circuits/misc-circuitdata.json) | `1992b51855e703845f14bf5b9421eb6b1f64c456` (#3191), last changed in `57f639faf0e0c5cb22874738dd1f738cef92ef9d` (#3221) | `a37c8ef91e7919269c7654d33e992c0a47bdcf6bd77f5085acd50e9b2e5d00b4` |

What each one exercises:

- `gates-circuitdata.json`: one scope `Main` (id 11597572508) with Inputs `inp1`, `inp2`, Outputs `out1` to `out7` and one each of AndGate, OrGate, NandGate, NotGate, XnorGate, XorGate and NorGate. CircuitVerse's `gates.spec.js` runs it against `gates-testdata.json`, seven combinational testbenches with 26 rows in all.
- `subCircuit-circuitdata.json`: scope `Half-adder` (id 98622262167, an XOR and an AND) and scope `Main` (id 69980799589), a full adder built from two `SubCircuit` records that point at the half adder. Scope ids are JSON numbers while `orderedTabs` holds strings.
- `sequential-circuitdata.json`: one scope with TflipFlop, JKflipFlop, SRflipFlop, DflipFlop, Dlatch and Clock. The importer must refuse it.
- `misc-circuitdata.json`: ALU, Adder, Buffer, ControlledInverter, Splitter, TriState, Tunnel, TwoComplement and two identical ForceGate records that claim the same three nodes. The importer must refuse it.

## cv-frontend-vue fixtures (MIT)

| File | Upstream path at `009b690` | SHA-256 |
|---|---|---|
| `lights.json` | [`v1/src/simulator/spec/fixtures/editorPicks/lights.json`](https://github.com/CircuitVerse/cv-frontend-vue/blob/009b690c6db86a3c1e04aa2a0e855ccc8c373fce/v1/src/simulator/spec/fixtures/editorPicks/lights.json) | `eb4a07c805015eddb3fabecbe73db8b30f2675e5abfc6a3931b2f6572388c7a9` |

- `lights.json`: an Editor's Pick project, downloaded on 2026-10-19. Its scope `7400` (id 42876822287) wires four independent NAND gates to Outputs `3`, `6`, `8` and `11`, and leaves the second input of `NandGate[3]` unwired. Outputs `3`, `6` and `8` import; `11` doesn't. The importer refuses the other four scopes: three hold Flag, SubCircuit or Clock and display elements, and `HELLO` has no outputs.

## GateQuest output (not CircuitVerse data)

- `gates-circuitdata.cv`: `gates-circuitdata.json` re-serialized without whitespace (`json.dumps(data, separators=(",", ":"), ensure_ascii=False)`, no trailing newline), which for this file equals JavaScript `JSON.stringify(data)`, the bytes CircuitVerse's legacy Export writes. SHA-256 `f9dc5b8c17005b436cde7c20302399aef65039e7e438ee8d856a6b0d89896942`. It is derived from MIT-licensed data and stays under that license.
- `expected/*.json`: results of GateQuest's Python reference importer (`cv_import_check.py`, an unpublished prototype that this package ports) on the fixtures above, using the MIT TAP-02 reference evaluator from [TapeOutProtocol/TAPs](https://github.com/TapeOutProtocol/TAPs/tree/main/assets/tap-02) to check every netlist. `src/parity.test.ts` requires this package to reproduce them. Truth-table rows list input bits in scope Input order; `inputs_packed_hex` is those bits packed LSB-first (TAP-02 §5).

  | File | Run | Result |
  |---|---|---|
  | `gates.out1-and.json` .. `gates.out7-nor.json` | gates, one output each | accepted; AND 2, OR 3, NAND 1, NOT 1, XNOR 5, XOR 4, NOR 4 NANDs |
  | `gates.out1-out6.json` | gates, `out1` and `out6` | accepted, 5 NANDs (AND and XOR share NAND(inp1, inp2)) |
  | `gates.all-outputs.json` | gates, no selection | refused, 7 outputs |
  | `subCircuit.half-adder.json` | scope `Half-adder` | accepted, 5 NANDs |
  | `subCircuit.main.json` | scope `Main` | refused, SubCircuit x2 |
  | `subCircuit.no-scope.json` | no scope chosen | refused, 2 scopes (this package always takes an explicit scope id) |
  | `sequential.json`, `misc.json` | only scope | refused, unsupported elements |

  The gates runs also replayed all seven testbenches of `gates-testdata.json`: 26 rows checked, 0 failed.
- `xlayer-xor-netlist.json`: `netlist(1)` and `circuitInfo(1)` of TapeOut processor `0x839bdD6fa7A66416A609A735e11DE5411B98574e` on X Layer (chain 196), written by `node packages/circuitverse/scripts/pin-xlayer-xor.mjs` from read-only JSON-RPC calls pinned to the block recorded in the file. Rerun the script to refresh it. The import test compares the compiled gates XOR against it byte for byte.

## Not copied

- cv-frontend-vue's Editor's Picks projects (`v1/src/simulator/spec/fixtures/editorPicks/`). They sit in an MIT repository but are user-made circuits from circuitverse.org whose authors' terms were not checked.
- `sequential-testdata.json` and `subCircuit-testdata.json`. The first is a sequential testbench and the second tests the full adder, which the importer refuses.
