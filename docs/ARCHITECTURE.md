# GateQuest architecture

GateQuest lets a learner wire a NAND circuit, watch it drive a small machine, compare it with real TapeOut circuits evaluated on X Layer, and reuse other people's published circuits as bricks through TapeOut `REF` composition.

This file is the contract between packages. If code and this file disagree, fix one of them in the same change.

## Layout

```text
apps/web/              Next.js 16 app (App Router, React 19, Tailwind 4, React Compiler)
packages/tapeout/      TAP-02 netlist codec, well-formedness, one-beat evaluator, bit packing,
                       pinned ABIs, X Layer config, read client (viem)
packages/logic/        Semantic circuit model, validation, editor commands + history,
                       3-valued evaluator, mission checks, compiler to TAP-02 netlists
packages/content/      Missions (JSON + zod schema) and the curated module registry with provenance
packages/circuitverse/ Restricted CircuitVerse .cv importer
scripts/chain-spike/   Reproducible live probes against X Layer (read-only) and anvil forks
tests/oracle/          Independent Boolean oracle and differential tests (black-box, public APIs only)
tests/e2e/             Playwright specs against `next start`; X Layer RPCs answered by a fake chain
                       that runs the pinned netlists, except @live specs (E2E_LIVE=1 pnpm test:e2e)
evidence/              Raw chain reads, golden vectors, latency logs referenced by public claims
```

Internal packages export TypeScript source (`"exports": { ".": "./src/index.ts" }`). There is no package build step. The web app lists them in `transpilePackages`; Vitest runs them directly.

Dependency direction: `tapeout` has no internal deps. `logic` depends on `tapeout`. `content` and `circuitverse` depend on `logic`. The app depends on all four. No cycles.

## Three evaluators, on purpose

1. `logic.evaluate` runs the editor's semantic graph with three-valued signals (`0`, `1`, `null` for floating). The UI and the machine scene use it.
2. `tapeout.beat` runs TAP-02 netlist bytes exactly as the processor contract does. It checks compiled drafts and re-checks chain reads.
3. `tests/oracle` derives expected outputs from plain Boolean functions and mission truth tables. It never imports implementation internals.

A single buggy implementation must not be able to validate itself, so every compiled draft is checked by evaluating the semantic graph and the compiled netlist on all input vectors and comparing them.

## Source-of-computation labels

Every result shown to a user carries exactly one of these, and the label is derived from the same object that drives the scene:

| Label | Meaning |
|---|---|
| `LOCAL_DRAFT` | computed in the browser from the learner's unpublished graph |
| `CHAIN_REFERENCE` | returned by `eval` on a published circuit on X Layer (chain 196) |
| `CHAIN_USER_PUBLISHED` | returned by `eval` on a circuit the user taped out and we read back |
| `LOCAL_REF_PREVIEW` | a composition evaluated locally using cached module truth tables |
| `CHAIN_PARENT_REF_VERIFIED` | `eval` on a deployed parent whose netlist we read back and decoded, containing a `REF` to another author's circuit |

A chain label is only shown after the RPC response arrives. A failed or timed-out read never falls back to a local value under a chain label. Out-of-order responses (inputs changed while a read was in flight) are discarded.

## Bit order

Inputs, outputs and state are packed LSB-first per TAP-02 §5: bit `i` is bit `i mod 8` of byte `floor(i/8)`. Input `index 0` is bit 0. For two inputs A (index 0) and B (index 1): `A=1,B=0` packs to `0x01`, `A=0,B=1` to `0x02`, `A=1,B=1` to `0x03`. The UI always shows the packed byte next to the named bits. (The PRD's example strip writes `0b10` for `A=1,B=0`; that is MSB-first notation and is not what the chain receives.)

## packages/tapeout API

```ts
// types.ts: Hex, Address, Bit, Element (NAND | LATCH | REF), Netlist, CircuitRef, CircuitInfo,
//           ResolvedCircuit, CircuitResolver, NetlistIssue(+Code), BeatResult, ChainEvaluation

// codec.ts
encodeNetlist(elements: readonly Element[]): Uint8Array
decodeNetlist(bytes: Uint8Array, nIn: number): Element[]          // throws NetlistError on bad opcode / truncation
class NetlistError extends Error { code: NetlistIssueCode; offset?: number; element?: number }
netlistDigest(bytes: Uint8Array): Hex                              // keccak256

// well-formed.ts
checkNetlist(netlist: Netlist, resolve?: CircuitResolver): NetlistIssue[]  // [] means well-formed; issues in record order,
                                                                           // so issues[0] is what tapeout() would revert with
checkNetlistBytes(bytes: Uint8Array, nIn: number, nOut: number, resolve?: CircuitResolver): NetlistIssue[]
                                                                   // the same for raw bytes, read field by field as tapeout()
                                                                   // reads them, so bytes that do not decode still get its revert
signalCount(netlist: Netlist): number                              // 2 + nIn + signals produced by elements

// evaluate.ts
circuitStats(netlist: Netlist, resolve: CircuitResolver): { nState: number; gateCount: number }  // flattened like circuitInfo
beat(netlist: Netlist, state: readonly Bit[], inputs: readonly Bit[], resolve: CircuitResolver, limits?: EvalLimits): BeatResult
evaluateCombinational(netlist: Netlist, inputs: readonly Bit[], resolve: CircuitResolver): Bit[]  // throws if nState > 0
truthTable(netlist: Netlist, resolve: CircuitResolver): Bit[][]    // rows indexed by packed input; nIn <= 16
interface EvalLimits { maxDepth: number; maxGates: number }        // defaults 32 and 200_000

// packing.ts
packBits(bits: readonly Bit[]): Hex                                // exactly ceil(n/8) bytes; [] -> "0x"
unpackBits(data: Hex | Uint8Array, n: number): Bit[]               // lenient like the contracts
indexToBits(index: number, n: number): Bit[]                       // LSB-first
bitsToIndex(bits: readonly Bit[]): number

// chain.ts
X_LAYER                                                            // chainId 196, factory, multicall3, rpcUrls, explorer URL builders
factoryAbi, circuitsAbi, transistorsAbi                            // `as const`, only verified entries

// client.ts
createTapeoutReader(options?: { rpcUrls?: readonly string[]; rpcUrl?: string; timeoutMs?: number; allowLocalFork?: boolean }): TapeoutReader
                                                                   // rpcUrls defaults to X_LAYER.rpcUrls; rpcUrl is
                                                                   // shorthand for one endpoint; timeoutMs is per attempt;
                                                                   // loopback and private-network endpoints are refused
                                                                   // (RangeError) unless allowLocalFork is set
interface TapeoutReader {
  getBlockNumber(): Promise<bigint>
  getCircuitInfo(ref: CircuitRef): Promise<CircuitInfo>
  getNetlist(ref: CircuitRef): Promise<Netlist>
  getOwner(ref: CircuitRef): Promise<Address>
  isRegisteredCpu(cpu: Address): Promise<boolean>
  getTapeoutFee(cpu: Address): Promise<bigint>
  evaluate(ref: CircuitRef, inputs: readonly Bit[], options?: EvaluateOptions): Promise<ChainEvaluation>
  evaluateMany(ref: CircuitRef, rows: readonly (readonly Bit[])[], options?: EvaluateOptions): Promise<ChainEvaluation[]>  // <= 32 evals per eth_call, one block
  loadClosure(ref: CircuitRef, options?: { maxCircuits?: number }): Promise<{ root: ResolvedCircuit; resolve: CircuitResolver; refs: CircuitRef[] }>
                                                                   // maxCircuits counts the root; only registered processors
}
interface EvaluateOptions { nOut?: number; signal?: AbortSignal; timeoutMs?: number; blockNumber?: bigint }
                                                                   // blockNumber runs every eval at that block
type ChainNetwork = "x-layer" | "local-fork"                       // on every ChainEvaluation a reader returns
```

`evaluate` and `evaluateMany` send the processor's `eval(id, inputs)` calls to Multicall3 (`aggregate3`), bundled with `getBlockNumber()`, so every result carries the exact block it ran at. One `eth_call` carries at most 32 evals, so a truth table of up to 32 rows is one round trip; 32 evals of a 101-NAND circuit used 7.9M of the RPCs' 50M `eth_call` gas cap, while 256 in one call needed 63M and always failed. Larger tables take one call after another, and every call after the first is pinned to the block the first one reported, so all rows of one `evaluateMany` come from one block and one endpoint. `aggregate3` hides a failing call's revert reason behind "Multicall3: call failed", so the reader asks the first row of a refused call again directly: a processor revert is reported as such, and if the row answers, the call was too big for the gas cap and it and every later call are cut to half its size. A single row that fits in no call is `EVAL_TOO_LARGE`, which retrying cannot fix. Processors are beacon proxies, so a direct eval that runs out of gas comes back as a revert with no data, not as an out-of-gas error, and the reader reads that revert as `EVAL_TOO_LARGE` too (measured on 2026-10-19). Each `ChainEvaluation` still records the inner `eval` calldata and the endpoint that answered, so a reviewer can repeat the direct call with `cast call <cpu> "eval(uint256,bytes)(bytes)" <id> <packedInput> --block <n>`. The reader checks `eth_chainId == 196` on each endpoint it uses, once per instance, and refuses to report results from any other chain.

`loadClosure` reads nothing from a contract the factory has not registered (`isCPU`, asked once per processor per reader): a root on such a contract is refused with `REF_NOT_CPU`, and a REF to one is left out of `resolve`, so `checkNetlist` reports it as `REF: unresolved`, the way `tapeout` would revert on it.

An anvil fork of X Layer answers `eth_chainId` with 196 too, so the chain id alone cannot keep a fork's results from being shown as X Layer's. The reader therefore refuses loopback and private-network endpoints (`localhost`, `127.0.0.0/8`, `10/8`, `172.16/12`, `192.168/16`, link-local, `::1`, `fc00::/7`) unless its caller passes `allowLocalFork`, and marks everything read through such an endpoint `network: "local-fork"`. A hostname that DNS points at a private address is not detected.

```ts
// publish.ts: never signs or sends; the user's wallet does
quoteTapeout(options: { cpu; netlist; from; rpcUrls?; allowLocalFork?; signal? }): Promise<TapeoutQuote>
                                                                   // frozen; ready + blockers; network; issuedAt;
                                                                   // processorCodeHash; implementation pins
tapeoutTransaction(quote: TapeoutQuote): TapeoutTransaction        // { chainId, from, to, data, value, gas }; only a quote
                                                                   // quoteTapeout returned, ready, and at most
                                                                   // QUOTE_MAX_AGE_MS (60 s) old; RangeError otherwise
confirmTapeout(options: { txHash; quote; expectedTruthTable?; rpcUrls?; allowLocalFork?; timeoutMs?; signal? }): Promise<TapeoutConfirmation>
                                                                   // PENDING | PUBLISH_FAILED | PUBLISHED_VERIFIED |
                                                                   // PUBLISHED_STORED | PUBLISHED_UNVERIFIED, each with network

// errors.ts
explainChainError(error: unknown): { code: string; message: string; retryable: boolean }
                                                                   // chain reads and the publish core only; wallet failures
                                                                   // go to explainWalletError (apps/web/lib/wallet.ts), the
                                                                   // one place their copy lives
```

## packages/logic API

```ts
// types.ts: Circuit, CircuitNode (INPUT | OUTPUT | NAND | MODULE), Wire, PinRef, ModuleBinding, Signal,
//           Issue(+Code), Evaluation, TruthTableRow, MissionCheck, CompileResult, Command, History, ConnectCheck

pinKey(ref: PinRef): string                                        // `${node}:${pin}`
pinsOf(node: CircuitNode): { inputs: PinName[]; outputs: PinName[] }
pinDirection(node: CircuitNode, pin: PinName): PinDirection | undefined
nextNodeId(circuit: Circuit, kind: NodeKind): NodeId               // "nand-1", "nand-2"... smallest that no node or wire names
nodeLabel(node: CircuitNode): string                               // "NAND 2", "Sensor A", module label

validate(circuit: Circuit): Issue[]
canConnect(circuit: Circuit, from: PinRef, to: PinRef): ConnectCheck   // human reason on failure

applyCommand(circuit: Circuit, command: Command): Circuit          // pure; removeNode also removes its wires
createHistory(circuit: Circuit): History
pushCommand(history: History, command: Command): History           // clears future
undo(history: History): History
redo(history: History): History

evaluate(circuit: Circuit, inputs: readonly Bit[]): Evaluation      // 3-valued; cycles yield null on the loop
truthTable(circuit: Circuit): TruthTableRow[]
checkMission(circuit: Circuit, expected: Bit[][]): MissionCheck    // expected[packedIndex] = output bits

compile(circuit: Circuit): CompileResult
verifyCompiled(circuit: Circuit, compiled: Extract<CompileResult, { ok: true }>, resolve: CircuitResolver):
  { equivalent: boolean; mismatchedRows: number[]; unresolved: CircuitRef[] }
```

### Compiler rules

- Inputs map to signals `2 + index`. Only elements in the fan-in cone of some output are emitted; dead gates are reported as warnings and not published.
- NAND emits `00 a b`; MODULE emits `02 cpu id nIn nOut ins…` and produces `nOut` signals.
- The processor reads outputs as the last `nOut` produced signals. The compiler first tries to schedule output-driving elements last, in output order (each such element's outputs must map exactly, consecutively and in pin order, onto the outputs, and nothing else may depend on them). If that is impossible (an output wired straight from an input, one signal on two outputs, a tail element feeding another gate), it appends a NOT-NOT pair per output and reports `bufferedOutputs`. It never changes the circuit's meaning silently.
- Scheduling is deterministic (Kahn's algorithm, ties broken by node order) so the same draft always produces the same bytes and digest.
- Unconnected input pins inside the output cone, cycles and module pin mismatches are compile errors.

## Talking to X Layer

Measured on 2026-10-18 (details in `evidence/`):

- Browsers call public X Layer RPCs directly. `rpc.xlayer.tech`, `xlayerrpc.okx.com`, `xlayer.drpc.org` and `196.rpc.thirdweb.com` all allow cross-origin calls: three answer the preflight with `Access-Control-Allow-Origin: *` and `xlayer.drpc.org` echoes the requesting origin. No server proxy sits between a learner and the chain. `tapeout.net/rpc-xlayer` rejects cross-origin requests and is never used.
- The reader takes an ordered RPC list (`X_LAYER.rpcUrls`: the four above, official first). An endpoint that answers HTTP 429/502/503/504, or JSON-RPC `-32016` inside HTTP 200, gets the same request again after 250 ms and then 500 ms, three attempts in all. A read moves to the next endpoint when its endpoint stays overloaded, cannot be reached or times out (the timeout applies to each attempt). Every other failure is final: another HTTP or JSON-RPC error, a revert, a wrong chain id, or a read the caller cancelled. Each `ChainEvaluation` records the endpoint that answered.
- One truth-table comparison of up to 32 rows is one `eth_call` (Multicall3, 4 rows for a 2-input module). Observed latency from one machine: 0.3 to 1.3 s, outliers near 1.7 s. Wait states are designed for that range.
- `eth_call` is capped at 50M gas on the official RPC; `eth_getLogs` at 100 blocks. Provenance that needs logs (TapedOut author, tapeout tx) is computed offline and pinned in `packages/content`, never fetched by the browser.
- TapeOut contracts on X Layer are upgradeable beacon proxies; the factory (owner: a 3-of-5 Safe) is not sealed. The app discloses this, pins implementation addresses and the processor proxy's code hash, re-checks them before any publish, and checks them again at the block the tape-out landed in.

## Publishing

- Compositions of published modules compile to REF-only parents. A REF burns no transistors, so publishing one costs exactly `TAPEOUT_FEE` (0.0013 OKB, a compile-time constant; any other amount reverts) plus 210k to 270k gas, depending on the number of REFs and on whether the sender or the processor already holds a circuit. Measured on forks: 211,637 to 254,799 gas in the write-path checks of 2026-10-18, and 237,699 to 267,899 for the two seed compositions on CPU #0 and on a new processor in `evidence/chain/fork-rehearsal-2026-10-19.json` (the re-run in `fork-rehearsal-2026-10-19T22-19-13Z.json` measured the same gas). A sender's first circuit on a processor costs about 17,100 gas more, and each further REF about 22k to 26k. Fork-verified: a REF-only parent from an address holding zero transistors, a two-author half adder, a cross-processor parent and a nested AND3.
- A learner's own NAND design tapes out NAND-native, burning real transistors minted on the target processor. GateQuest does not wrap NANDs in REFs to someone else's 1-NAND circuit to avoid buying transistors.
- Before the wallet prompt: chain id 196, pinned implementation addresses, `isCPU` for the target and every REF child, the target's code hash (TapeOut's processor proxy, which also pins its beacon), child pin counts from `circuitInfo`, live `TAPEOUT_FEE`, and a dry-run `eth_call` of the exact `tapeout` with a balance state override that returns the circuit id the transaction will mint. When the pins differ, the quote stops there and reads nothing else. The transaction is built only from a quote at most 60 s old, and the wallet is handed it only while it is on X Layer with the quoted account selected. The quoted cost is an estimate at the quoted gas price: the wallet picks the price it pays.
- After the receipt, everything is read at the receipt's block: the transaction is compared with the quoted call, the implementation pins and the processor's code hash are checked again, `TapedOut` is parsed, the netlist is read back and compared byte for byte, and every row is evaluated on chain and compared with the local preview's truth table, which the caller must supply. Only then is the circuit labelled verified (`PUBLISHED_VERIFIED`). A circuit with LATCHes or more than 8 inputs is not compared row by row, so it is `PUBLISHED_STORED` and never shown as verified; a failed check makes it `PUBLISHED_UNVERIFIED`. A node that has not caught up with the receipt's block is reported as such, not as a missing circuit. Once a receipt exists, `confirmTapeout` returns a result whatever its reads do. Without one it returns `PENDING`, whose copy says the tape-out was sent and must not be sent again; `timeoutMs` is a deadline that cuts off a hung poll.
- The wallet module asks the same wallet where the transaction went once it answers, and reports a transaction sent on another chain, or changed, at once with its hash. Fees in the confirmation add the receipt's L1 data fee and the OP Stack operator fee, which the GasPriceOracle prices at the receipt's block (both 0 on X Layer on 2026-10-19).
- Results read through a local fork carry `network: "local-fork"`, and their copy names the fork instead of X Layer.
- TapeOut's web client (checked 2026-10-18) tells users that sub-circuits are read from BNB Chain only and that a circuit can go to X Layer only if it references no sub-circuit. The X Layer contracts themselves accept REF parents (fork-verified, and on mainnet: Cerebr #37). GateQuest reads REF children from chain 196.

## Data and persistence (P0)

There is no database in P0. Guest drafts live in `localStorage` with explicit export. Share links carry the draft in the URL and are labelled `Shared link — offchain`. A published module's identity is its chain identity `(processor, circuitId)`, so `/m/<cpu>/<id>` loads straight from X Layer. The curated registry in `packages/content` adds names, categories and verification evidence, never outputs.

## Deviations from the PRD

- No `packages/ui`. Design tokens and primitives live in `apps/web` until a second consumer exists.
- No accounts, PostgreSQL or teacher studio in P0 (PRD marks them P1/P2).
