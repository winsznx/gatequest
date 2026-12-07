# GateQuest

**A browser logic workshop where learners wire NAND gates to make machines move, then reuse circuits other people published on X Layer through TapeOut `REF` composition.**

[![CI](https://github.com/winsznx/gatequest/actions/workflows/ci.yml/badge.svg)](https://github.com/winsznx/gatequest/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6)
![Next.js](https://img.shields.io/badge/Next.js-16-black)
![X Layer](https://img.shields.io/badge/X%20Layer-mainnet%20196-111)

Live app: **https://gatequest-seven.vercel.app**

<p>
  <img src="docs/screenshots/home-hero-desktop.png" alt="GateQuest home: a conveyor gate driven by a published AND circuit, labelled X Layer reference with its block" width="68%">
  <img src="docs/screenshots/home-hero-phone.png" alt="GateQuest home on a phone" width="24%">
</p>

<img src="docs/screenshots/home-two-author-adder-desktop.png" alt="Parent circuit #125: two REFs to an XOR and an AND published by two other authors" width="93%">

## On X Layer mainnet (chain 196)

Prepublished parent circuits, taped out by GateQuest and read back with every truth-table row evaluated on chain:

| Circuit | Processor | Circuit ID | Children (via `REF`) | Tape-out tx |
|---|---|---|---|---|
| Two-author half adder | OnlyTestXLayer (CPU #0) `0x839bdD6fa7A66416A609A735e11DE5411B98574e` | **#125** | XOR #1 on OnlyTestXLayer (author `0x571d…aF15`), AND #1 on GateSmith (author `0x254e…828b`) | [`0xffd67962…c9b58c`](https://www.oklink.com/xlayer/tx/0xffd67962a2ef5eb1fa105c8e59bdc53035bfbeef32ba1200c4be102fc1c9b58c) |
| Press interlock (3-input AND) | OnlyTestXLayer (CPU #0) `0x839bdD6fa7A66416A609A735e11DE5411B98574e` | **#124** | AND #1 on GateSmith, used twice | [`0x2448be30…19f25c`](https://www.oklink.com/xlayer/tx/0x2448be303ec249d5e398758a6e7bfc56b9c41654521d1f2780b448bf8a19f25c) |

Published circuits by other authors that GateQuest evaluates live:

| Module | Processor | Circuit ID |
|---|---|---|
| AND | GateSmith `0x40dd85697dfBBa97887c6dD058d2396eDd83e826` | #1 |
| AND | Policy Processor `0x6F74553bAe997e896AD76BaC27401602A01790E8` | #1 |
| AND, OR | Cerebr `0xB04EB79D1A5EECaabAAfF7B77d7c27578EE693FF` | #1, #2 |
| XOR | FAB-Genisis `0x87BFCa3494Aa228fF589ab9B642143A5e8c8F9a6` | #53 |
| XOR | OnlyTestXLayer `0x839bdD6fa7A66416A609A735e11DE5411B98574e` | #1 |
| LATCH reference (`step`) | Remembrance Seal `0x0DBa1BcB8Abdc1BE2A0a2F9d9DDc745f32297239` | #2 |

TapeOut contracts: factory proxy `0x1f09DAeFA827f02CBb40967cc91b259763760761`, circuits beacon `0xf70d1ed4f62CF3780157B0b421b7E2F45bD0991C`. GateQuest publisher address `0x61Fa2177a5e5470BE75a7c4d947E39a156f3015d`.

## Summary

GateQuest turns a small logic circuit into something that does visible work. A learner flips two sensors on a conveyor, wires the rule from NAND gates, and watches the gate open. The same inputs then run against a circuit someone else published with TapeOut on X Layer, and the answer appears next to the local one with the block number and RPC endpoint that produced it. In the later missions the parts tray holds no gates at all, only other authors' published circuits, and the finished machine can be published as a new TapeOut parent that calls them by `REF`.

## What it is

- **Workshop** (`/play/:mission`): machine scene, wiring board, truth table, hints and a cause-and-effect strip, across five missions (loading gate, diverter, alarm beacon, stamping press, two-author adder).
- **Module library** (`/modules`, `/m/:cpu/:id`): curated published TapeOut circuits with processor, circuit ID, author and live `eval`.
- **Publish wizard**: compiles a machine to a TAP-02 netlist, quotes the live `TAPEOUT_FEE`, dry-runs the exact transaction, sends it from the learner's own wallet, then reads the circuit back.
- **CircuitVerse import** (`/import`): opens a restricted subset of `.cv` projects and keeps the original file intact.
- **Teacher studio** (`/teach`): assign missions with one link and collect checksummed progress codes, with no student accounts.
- **Proof page** (`/proof`): live latency measurement from your browser and the evidence behind every claim.

## The problem it solves

1. A circuit drawn in a simulator stays a drawing. Reusing it in someone else's project means exporting files and redrawing ([CircuitVerse #6553](https://github.com/CircuitVerse/CircuitVerse/issues/6553)).
2. Boolean logic is abstract until it changes something you can see.
3. Teachers running logic labs spend setup time on accounts and have little view of which cases a class keeps getting wrong.

GateQuest makes every circuit drive a machine, lets published circuits be reused by reference with public provenance, and gives teachers a one-link assignment with per-case results.

## How it works

```mermaid
flowchart LR
  A[Learner wires NAND gates] --> B[logic.evaluate in browser<br/>label: Local preview]
  B --> S[Machine scene + cause strip]
  A --> C[compile to TAP-02 netlist<br/>REF records for modules]
  C --> V[tapeout.beat + verifyCompiled<br/>all input rows]
  M[Published TapeOut circuit] -->|eval via X Layer RPC<br/>Multicall3, pinned block| R[X Layer reference]
  R --> S
  V --> Q[quoteTapeout: live fee, dry run]
  Q --> W[Learner's wallet signs tapeout]
  W --> X[confirmTapeout: netlist read back,<br/>every row evaluated]
  X --> P[Parent circuit on X Layer]
```

1. The editor's graph runs locally with three-valued signals, so the machine responds instantly. That result is always labelled local preview.
2. A reference comparison calls `eval` on a published circuit for the same inputs, bundled with `getBlockNumber` in one Multicall3 call so each answer names its block.
3. Modules in the tray compile to TapeOut `REF` records. Before anything is signed, the compiled netlist is evaluated against the editor's graph on every input row.
4. Publishing quotes the live fee, dry-runs the transaction with a balance override, and checks that TapeOut's factory and circuit implementations match the reviewed ones.
5. After the transaction lands, GateQuest reads the netlist and `circuitInfo` back and evaluates every row on X Layer. Only then is it labelled a parent circuit on X Layer.

## Key features

| Area | Capability |
|---|---|
| Learning | Five missions, including a remembered-signal lesson with LATCH and `step`, truth-table testing, progressive hints, keyboard and list-view wiring, phone layout |
| X Layer reads | Browser-direct `eval` with RPC failover, block provenance and measured latency per answer |
| Composition | REF-only parents that reuse other authors' circuits, two of them live on mainnet |
| Publishing | Live fee quote, dry run, implementation pinning, read-after-write verification |
| Honesty | Three result labels that never share a badge; chain failures shown, never replaced with local values |
| Import | CircuitVerse `.cv` importer for single-scope combinational gate circuits, with an issue report |
| Teaching | `/teach` classes, assignment links, progress codes, common failing cases, CSV export |

## Verified results

| Result | How to reproduce |
|---|---|
| Parents #124 and #125 on CPU #0 return their mission truth tables on X Layer | `pnpm --filter @gatequest/content pin-seeds --tapeout-tx <hash> --key <key> --dry-run` re-reads and re-evaluates; raw answers in `evidence/chain/seed-*.json` |
| Seed tape-outs cost 0.0013 OKB fee each plus gas, 0.00260977 OKB in total | `evidence/chain/publish-seeds-send-2026-12-07T15-08-29Z.json` |
| Local TAP-02 evaluator equals X Layer `eval` on 3,163 published truth tables (catalog scan, 2026-10-18) | `node scripts/chain-spike/scan-catalog.mjs` (first place TapeOut's TAP-02 reference vectors at `internal/research/tap02-vectors.json`) |
| Remembrance Seal #2's live `step` equals the local TAP-02 beat on all 8 state and input rows | `node scripts/chain-spike/latch-step.mjs`; raw answers in `evidence/chain/latch-step-*.json` |
| Unit, oracle and differential tests pass | `pnpm test` |

Live latency depends on your network and the RPC, so GateQuest measures it in your browser on [/proof](https://gatequest-seven.vercel.app/proof) instead of quoting a number.

## How it is built

- Three independent evaluators (editor graph, TAP-02 netlist, Boolean oracle), so one buggy implementation cannot validate itself.
- Every chain write is quoted with live fees and dry-run first, and TapeOut implementation addresses are pinned. When TapeOut upgraded its factory on 2026-11-08, publishing stopped until the new code was reviewed and re-pinned.
- No database and no accounts. Drafts, classes and progress codes stay in the browser.
- The rules every change follows are in [BUILD_CONTRACT.md](BUILD_CONTRACT.md).

| Milestone | State |
|---|---|
| Live `eval` slice, five missions, module library | Built |
| Sequential lesson checked against a live LATCH `step` | Built |
| CircuitVerse `.cv` import | Built |
| Publish wizard with read-after-write verification | Built |
| Two cross-author REF parents on mainnet | Built |
| Teacher studio with progress codes | Built |
| Server-backed classes and saved accounts | Next |
| Own GateQuest processor (needs 0.1 BEM since the factory upgrade) | Planned |

## Quick start

Requires Node 24+ and pnpm 11.

```bash
git clone https://github.com/winsznx/gatequest.git
cd gatequest
pnpm install
pnpm dev            # http://localhost:3000
```

## Reproduce the results

```bash
pnpm typecheck && pnpm lint      # types and Biome
pnpm test                        # unit, oracle and differential tests (Vitest)
pnpm test:e2e                    # Playwright against two production builds and an in-memory TapeOut
E2E_LIVE=1 pnpm test:e2e         # adds the @live specs that read X Layer mainnet
pnpm --filter @gatequest/content pin-seeds \
  --tapeout-tx 0xffd67962a2ef5eb1fa105c8e59bdc53035bfbeef32ba1200c4be102fc1c9b58c \
  --key two-author-half-adder --dry-run   # re-verify parent #125 on mainnet, writes nothing
```

## Run it anywhere

| Environment | How |
|---|---|
| Laptop | `pnpm dev`, or `pnpm build && pnpm --filter @gatequest/web start` |
| Vercel | `vercel build --prod && vercel deploy --prebuilt --prod` from the repo root (root directory `apps/web`) |
| Any Node host | `pnpm build`, then `next start` in `apps/web` |

## Command reference

| Command | What it does |
|---|---|
| `pnpm dev` | Next.js dev server |
| `pnpm build` | Production build of the web app |
| `pnpm test` | Vitest across packages and tests |
| `pnpm test:e2e` | Playwright end-to-end suite |
| `pnpm --filter @gatequest/content pin-seeds` | Read a mainnet tape-out, check it and pin it into content |
| `node packages/content/scripts/publish-seeds.mjs [--send]` | Quote (default) or send GateQuest's seed tape-outs from a key in `.env` |
| `node scripts/chain-spike/fork-verify.mjs` | Rehearse the write path on an anvil fork of X Layer |

## Project structure

```text
apps/web/              Next.js 16 app: workshop, modules, import, teacher studio, proof
packages/tapeout/      TAP-02 codec and evaluator, X Layer reads, tape-out quote and confirm
packages/logic/        Circuit model, validation, editor commands, evaluator, compiler
packages/content/      Missions, machines, curated modules, pinned seed parents
packages/circuitverse/ Restricted CircuitVerse .cv importer
scripts/chain-spike/   Read-only live probes and anvil fork rehearsals
tests/                 Oracle, end-to-end and fork suites
evidence/              Raw chain reads and transactions behind public claims
docs/                  Architecture and design system
```

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): package contracts, evaluators, chain reads and the publish path
- [docs/DESIGN.md](docs/DESIGN.md): design tokens and interaction rules
- [BUILD_CONTRACT.md](BUILD_CONTRACT.md): the rules for labelling local and chain results

## Contributing and security

Issues and pull requests are welcome. Report security problems privately as described in [SECURITY.md](SECURITY.md).

GateQuest is an independent project and is not affiliated with OKX, X Layer or TapeOut.

## License

[MIT](LICENSE)
