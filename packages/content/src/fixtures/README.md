# Fixtures

Each file holds the `facts` that `scripts/pin-seeds.mjs --dry-run --json` read from X Layer mainnet for one real transaction, at block 73,688,000, on 2026-10-20: the receipt and transaction exactly as `rpc.xlayer.tech` returned them, and the views the script read at that block. `seed-checks.test.ts` runs the checks on them, so the parsing is tested on what the chain actually returns. The `command` field repeats the read.

| File | Transaction | What it is |
|---|---|---|
| `xor-tapeout-cpu0.json` | `0x407402bee88c4663f64ea2c4c3184277c381f32546c4bceaabc8a31776b49210` | XOR #1 taped out on CPU #0 straight from its author's wallet; NAND-native, so not a REF-only parent |
| `trace-parent-tapeout.json` | `0x17aad8c2a3aec1d050966e5ff87cabf235c1cfd2b309f8058f08978d5f7a775f` | TRACE parent #2 on CPU #243, a REF-only parent of a curated module by another author, sent through a contract |
| `gatesmith-create-cpu.json` | `0xb3edbbeed00b44276a38781cfbd4b7d6108fda6dffa3202cfa8721f87da00229` | The createCPU that made CPU #237, GateSmith, a TapeOut processor that is not GateQuest's |

None of them is a transaction GateQuest made: GateQuest's processor and seeded parents do not exist yet, so the passing cases in the tests are built from the missions and the curated registry instead.
