# GateQuest architecture

GateQuest lets a learner wire a NAND circuit, watch it drive a small machine, compare it with real TapeOut circuits evaluated on X Layer, and reuse other people's published circuits as bricks through TapeOut `REF` composition.

This file is the contract between packages. If code and this file disagree, fix one of them in the same change.

## Layout

```text
apps/web/              Next.js 16 app (App Router, React 19, Tailwind 4, React Compiler)
packages/tapeout/      TAP-02 netlist codec, well-formedness, one-beat evaluator, bit packing,
                       pinned ABIs, X Layer config, read client (viem), and the write paths that
                       quote and confirm tape-outs, processor creation and transistor mints
packages/logic/        Semantic circuit model, validation, editor commands + history,
                       3-valued evaluator, mission checks, compiler to TAP-02 netlists
packages/content/      Missions, machines, the curated module registry with provenance, and
                       GateQuest's own processor and prepublished parents; generated JSON is
                       imported unparsed, and its zod schemas run in tests and scripts only
packages/circuitverse/ Restricted CircuitVerse .cv importer
scripts/chain-spike/   Reproducible live probes against X Layer (read-only) and anvil forks
tests/oracle/          Independent Boolean oracle and differential tests (black-box, public APIs only)
tests/e2e/             Playwright specs against `next start` of two builds; X Layer RPCs answered by a
                       fake chain that runs TapeOut in memory, a test wallet announced over EIP-6963,
                       except @live specs (E2E_LIVE=1 pnpm test:e2e)
tests/fork/            The fork UI rehearsal: the real app in a browser against an anvil fork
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
//           ResolvedCircuit, CircuitResolver, NetlistIssue(+Code), BeatResult, ChainEvaluation,
//           RpcAttempt { url; outcome; ms }, RpcAttemptOutcome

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
factoryAbi, circuitsAbi, transistorsAbi                            // `as const`, only verified entries; abi.test.ts holds each
                                                                   // to scripts/chain-spike/abi (built from live bytecode)

// client.ts
createTapeoutReader(options?: { rpcUrls?: readonly string[]; rpcUrl?: string; timeoutMs?: number; allowLocalFork?: boolean }): TapeoutReader
                                                                   // rpcUrls defaults to X_LAYER.rpcUrls; rpcUrl is
                                                                   // shorthand for one endpoint; timeoutMs is per attempt;
                                                                   // loopback and private-network endpoints are refused
                                                                   // (RangeError) unless allowLocalFork is set
interface TapeoutReader {
  getBlockNumber(options?: ReadOptions): Promise<bigint>
  getCircuitInfo(ref: CircuitRef, options?: ReadOptions): Promise<CircuitInfo>
  getNetlist(ref: CircuitRef, options?: ReadOptions): Promise<Netlist>
  getOwner(ref: CircuitRef, options?: ReadOptions): Promise<Address>
  isRegisteredCpu(cpu: Address, options?: ReadOptions): Promise<boolean>
  getTapeoutFee(cpu: Address, options?: ReadOptions): Promise<bigint>
  getProcessorName(cpu: Address, options?: ReadOptions): Promise<string>  // name(), cached per processor; free text,
                                                                   // so identify a processor by its address
  evaluate(ref: CircuitRef, inputs: readonly Bit[], options?: EvaluateOptions): Promise<ChainEvaluation>
  evaluateMany(ref: CircuitRef, rows: readonly (readonly Bit[])[], options?: EvaluateOptions): Promise<ChainEvaluation[]>  // <= 32 evals per eth_call, one block
  loadClosure(ref: CircuitRef, options?: LoadClosureOptions): Promise<{ root: ResolvedCircuit; resolve: CircuitResolver; refs: CircuitRef[] }>
                                                                   // maxCircuits counts the root; only registered processors
}
interface ReadOptions { signal?: AbortSignal; timeoutMs?: number }  // a fired signal rejects with ABORTED and sends nothing
interface EvaluateOptions extends ReadOptions { nOut?: number; blockNumber?: bigint }
                                                                   // blockNumber runs every eval at that block
interface LoadClosureOptions extends ReadOptions { maxCircuits?: number }
type ChainNetwork = "x-layer" | "local-fork"                       // on every ChainEvaluation a reader returns, and on every
                                                                   // TapeoutChainError it rejects with
ChainEvaluation.attempts?: readonly RpcAttempt[]                    // set by a reader: every attempt at the eth_calls that
                                                                   // carried the read's evals, in order, with endpoint,
                                                                   // outcome and duration; shared by the rows of one read
```

`evaluate` and `evaluateMany` send the processor's `eval(id, inputs)` calls to Multicall3 (`aggregate3`), bundled with `getBlockNumber()`, so every result carries the exact block it ran at. One `eth_call` carries at most 32 evals, so a truth table of up to 32 rows is one round trip; 32 evals of a 101-NAND circuit used 7.9M of the RPCs' 50M `eth_call` gas cap, while 256 in one call needed 63M and always failed. Larger tables take one call after another, and every call after the first is pinned to the block the first one reported, so all rows of one `evaluateMany` come from one block and one endpoint. `aggregate3` hides a failing call's revert reason behind "Multicall3: call failed", so the reader asks the first row of a refused call again directly: a processor revert is reported as such, and if the row answers, the call was too big for the gas cap and it and every later call are cut to half its size. A single row that fits in no call is `EVAL_TOO_LARGE`, which retrying cannot fix. Processors are beacon proxies, so a direct eval that runs out of gas comes back as a revert with no data, not as an out-of-gas error, and the reader reads that revert as `EVAL_TOO_LARGE` too (measured on 2026-10-19). Each `ChainEvaluation` still records the inner `eval` calldata and the endpoint that answered, so a reviewer can repeat the direct call with `cast call <cpu> "eval(uint256,bytes)(bytes)" <id> <packedInput> --block <n>`, and its `attempts` say how the read went: an endpoint that timed out or was overloaded, and how long each try took. The reader checks `eth_chainId == 196` on each endpoint it uses, once per instance, and refuses to report results from any other chain. Reads that start while that check is in flight wait for the same request, and it is cancelled only when every read waiting for it has been; a check that gets no answer is forgotten, so the next read asks again.

`loadClosure` reads nothing from a contract the factory has not registered (`isCPU`, asked once per processor per reader): a root on such a contract is refused with `REF_NOT_CPU`, and a REF to one is left out of `resolve`, so `checkNetlist` reports it as `REF: unresolved`, the way `tapeout` would revert on it.

An anvil fork of X Layer answers `eth_chainId` with 196 too, so the chain id alone cannot keep a fork's results from being shown as X Layer's. The reader therefore refuses loopback and private-network endpoints (`localhost`, `127.0.0.0/8`, `10/8`, `172.16/12`, `192.168/16`, link-local, `::1`, `fc00::/7`) unless its caller passes `allowLocalFork`, and marks everything read through such an endpoint `network: "local-fork"`. `endpointsNetwork(rpcUrls)` names that network before any read, so a page can say it reads from a fork from its first step. A hostname that DNS points at a private address is not detected.

```ts
// Write paths: none of them signs or sends; the user's wallet does. Each one quotes (frozen; ready +
// blockers; network; issuedAt; live fee; dry run with a balance override; gasLimit = eth_estimateGas
// + 20%; maxCostWei an estimate at the quoted gas price; implementation pins), builds the transaction
// only from a quote it returned, ready and at most QUOTE_MAX_AGE_MS (60 s) old (RangeError
// otherwise), and confirms by reading everything back at the receipt's block. Once a receipt
// exists a confirmation never rejects; a read that fails becomes a failed check, and confirming
// again re-runs every check. Without a receipt it is PENDING, whose copy says not to send it again.
// A failed one (PUBLISH_FAILED, PROCESSOR_FAILED, MINT_FAILED) says in `reverted` whether the
// receipt reverted, which kept the value it carried in the wallet, or the call went through
// without doing what was quoted, which spent it.
interface WalletTransaction { chainId: 196; from; to; data; value: bigint; gas: bigint }

// publish.ts
quoteTapeout(options: { cpu; netlist; from; rpcUrls?; allowLocalFork?; signal? }): Promise<TapeoutQuote>
                                                                   // processorCodeHash; children; predictedCircuitId
tapeoutTransaction(quote: TapeoutQuote): TapeoutTransaction        // = WalletTransaction, value exactly TAPEOUT_FEE
confirmTapeout(options: { txHash; quote; expectedTruthTable?; rpcUrls?; allowLocalFork?; timeoutMs?; signal? }): Promise<TapeoutConfirmation>
                                                                   // PENDING | PUBLISH_FAILED | PUBLISHED_VERIFIED |
                                                                   // PUBLISHED_STORED | PUBLISHED_UNVERIFIED, each with network;
                                                                   // PENDING carries cause: stopped (the caller's signal) |
                                                                   // not-mined | no-answer | failed, as processor and mint
                                                                   // confirmations do
QUOTE_MAX_AGE_MS, DEFAULT_CONFIRM_TIMEOUT_MS                       // 60 s; 120 s

// processor-setup.ts: GateQuest's own processor (factory.createCPU) and transistor mints
checkProcessorTerms(terms: ProcessorTerms, options?: { minSupplyCap? }): ProcessorTermIssue[]
                                                                   // { field, message }[]; [] when accepted. Non-empty name
                                                                   // and symbol without "TapeOut", "X Layer"/"XLayer" or
                                                                   // "OKX" in any case (spaces, dots, dashes or underscores
                                                                   // inside the first two count too) or control characters;
                                                                   // name <= 100; story <= MAX_STORY_LENGTH (280) code points;
                                                                   // supplyCap >= MIN_LISTED_SUPPLY_CAP (10,000, the
                                                                   // unverified listing rule) unless lowered; uint256 range
quoteCreateProcessor(options: ProcessorTerms & { from; minSupplyCap?; rpcUrls?; allowLocalFork?; signal? }): Promise<CreateProcessorQuote>
                                                                   // issues; deployFee (live); predicted { circuits,
                                                                   // transistors } from the dry run; notes (listing rule)
createProcessorTransaction(quote: CreateProcessorQuote): WalletTransaction
                                                                   // createCPU to X_LAYER.factory, value exactly deployFee
confirmCreateProcessor(options: { txHash; quote; rpcUrls?; allowLocalFork?; timeoutMs?; signal? }): Promise<ProcessorConfirmation>
                                                                   // PENDING | PROCESSOR_FAILED | PROCESSOR_VERIFIED |
                                                                   // PROCESSOR_UNVERIFIED with circuits, transistors,
                                                                   // creator, checks (transaction, implementation, event,
                                                                   // registration, code, terms), blockNumber, feePaidWei,
                                                                   // creditedWei (factory.owed refund in that block)
quoteMintTransistors(options: { transistors; id: 0 | 1; amount: bigint; from; rpcUrls?; allowLocalFork?; signal? }): Promise<MintQuote>
                                                                   // value = amount × mintPrice + protocolFee, read live;
                                                                   // cpu, registered, paired, supply left, held
mintTransactionFrom(quote: MintQuote): WalletTransaction           // mint(id, amount) to the transistors, value exactly value
confirmMint(options: { txHash; quote; rpcUrls?; allowLocalFork?; timeoutMs?; signal? }): Promise<MintConfirmation>
                                                                   // PENDING | MINT_FAILED | MINT_VERIFIED | MINT_UNVERIFIED
                                                                   // with checks (transaction, implementation, events,
                                                                   // balance) and the balance read back

// write-path.ts
findTransaction(options: { txHash; rpcUrls?; allowLocalFork?; windowMs?; signal? }): Promise<{ network; txHash; found }>
                                                                   // eth_getTransactionByHash until the network knows the
                                                                   // hash or windowMs (DEFAULT_FIND_WINDOW_MS, 12 s) passes;
                                                                   // rejects when no endpoint answered, so found: false always
                                                                   // means the network said so
placeOf(network)                                                   // "X Layer" or "the local fork of X Layer", for copy

// pins.ts
PINNED_IMPLEMENTATIONS                                             // factory implementation, both beacons' implementations,
                                                                   // circuits code hash (X Layer block 73,514,778)
PINNED_PROCESSOR_CODE_HASH                                         // a processor's 295-byte BeaconProxy (circuits beacon)
PINNED_TRANSISTORS_PROXY_CODE_HASH                                 // its transistors contract's (transistors beacon), read
                                                                   // live at block 73,686,416 on 2026-10-20

// errors.ts
explainChainError(error: unknown, network?: ChainNetwork): { code: ChainErrorCode; message: string; retryable: boolean }
                                                                   // chain reads and the write paths only; copy names the
                                                                   // network (the argument, else the one the error is
                                                                   // marked with, else X Layer) and never says X Layer for
                                                                   // a local fork. Wallet failures go to explainWalletError
                                                                   // (apps/web/lib/wallet.ts), the one place their copy lives
```

Processors are created and transistors minted the way circuits are published: from the user's wallet, quoted with live fees first. `createCPU` took at least `deployFee` (0.0066 OKB on 2026-10-18; since the factory upgrade found on 2026-12-07 it is 0.1 BEM, an ERC-20, see `SEED_HOST` below) and credits anything above it to `factory.owed(sender)`, so the transaction carries exactly the fee it quoted; the factory itself accepts any name, symbol, story, supply and price, so `checkProcessorTerms` holds GateQuest's own rules. A new processor is called verified only after its `CPUCreated` event (from the factory, nothing else), `isCPU`, both contracts naming each other, both proxies' code hashes and its terms read back all match at the receipt's block. A mint carries exactly `amount × mintPrice + protocolFee`, and is verified by its `Minted` and `TransferSingle` events and by the wallet's balance growing by exactly the amount in that block. A transistors contract is only quoted when its code is the pinned proxy and the registered processor it names in `circuits()` names it back in `transistors()`, since anyone can deploy a copy of the proxy. On a fork on 2026-10-20 (`processor-setup.fork.test.ts`), `createCPU` with GateQuest's terms used 762,934 gas, as in `evidence/chain/fork-rehearsal-2026-10-19.json`, a REF-only parent on the new processor 248,337, and its first mint, 1 NAND, 137,699.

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

## packages/content API

```ts
MISSIONS, MACHINES, signalBoard(nIn, nOut)                         // the campaign and its machines; frozen
CURATED_MODULES, CURATED_REGISTRY, getModule(key), resolveCuratedCircuit, toModuleBinding
                                                                   // src/modules.generated.json, pinned by
                                                                   // scripts/pin-modules.mjs
GATEQUEST_PROCESSOR: GateQuestProcessor | null                     // GateQuest's own processor; null until pinned
SEED_HOST: SeedHost                                                // GATEQUEST_PROCESSOR, else CPU #0 (FALLBACK_SEED_HOST)
SEEDED_COMPOSITIONS: readonly SeededComposition[]                  // parents the GateQuest team taped out on it
findSeededComposition(key: SeededCompositionKey): SeededComposition | null
GATEQUEST_PROCESSOR_NAME = "GateQuest", GATEQUEST_PROCESSOR_SYMBOL = "GQ"
```

The generated files (`modules.generated.json`, `gatequest.generated.json`) are imported as they are, frozen and unparsed, so zod stays out of the app's bundle. `modules-schema.ts` and `gatequest-schema.ts` hold them to their schemas in the package's tests, and the scripts check a whole file with them before writing it. App code never imports the schema files.

`SEED_HOST` is where seeded parents and learner publishes go: the pinned GateQuest processor, or X Layer CPU #0 (`OnlyTestXLayer`, `0x839bdD6fa7A66416A609A735e11DE5411B98574e`, exported as `FALLBACK_SEED_HOST`) while none is pinned. The fallback exists because on 2026-12-07 TapeOut's factory had been upgraded (implementation `0x336e9f0f4c3fee7c8c803377e4dea00293f4ae2a`, was `0x7495…d17b`): `createCPU` now pulls its `deployFee` of `10000000` (0.1 BEM) from the BEM ERC-20 at `0x60e62efa9405d6873c5deabd4e6cc91c25363952` with `transferFrom`, and a dry run without an allowance reverts with `ERC20InsufficientAllowance`. The hackathon FAQ says a project need not deploy its own processor, and a REF-only parent burns no transistors, so CPU #0's sold-out supply does not matter. With no processor pinned, `gatequestSeedsSchema` requires every seeded parent to sit on CPU #0.

`gatequest.generated.json` (format `gatequest-seeds/1`) starts empty. `pnpm --filter @gatequest/content pin-seeds --processor-tx <hash>` pins the processor once its `createCPU` is 10 or more blocks deep, and `pin-seeds --tapeout-tx <hash> --key press-interlock|two-author-half-adder` pins each seeded parent, after reading the transaction back from X Layer and checking it: a parent goes straight from the seeding wallet to the seed host and REFs only curated modules whose pinned authors are not its own. `--dry-run` checks without writing. Each pin writes `evidence/chain/seed-<key>.json` beside the seeds file, and a refusal is archived as `seed-<key>-failed-<time>.json`.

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
- The wallet module returns the hash the moment the wallet answers `eth_sendTransaction`; the machine shows it and starts the receipt poll on the publish RPC at once. Only then is the wallet asked for its own record of the hash (`checkSentTransaction`, 3 s deadline), and only that record counts: the chain the wallet is on now says nothing about where an earlier prompt sent it, since the user can switch networks while a prompt is open and many wallets bind a request to the network it arrived on. A record that names another chain, or another recipient, value or calldata, stops the poll and asks the publish RPC whether it knows the hash (`findTransaction`): if it does, the confirmation goes on; if it says it has none, the failure keeps the hash on screen and only then offers to quote again. A wallet that answers nothing, or too late, leaves it to the receipt. Fees in the confirmation add the receipt's L1 data fee and the OP Stack operator fee, which the GasPriceOracle prices at the receipt's block (both 0 on X Layer on 2026-10-19).
- Results read through a local fork carry `network: "local-fork"`, and their copy names the fork instead of X Layer.
- Where the app publishes: GateQuest's own processor (`GATEQUEST_PROCESSOR`), created once from the user's wallet on `/setup/processor` (not linked from the navigation, kept out of search), which quotes `createCPU` with GateQuest's terms (name GateQuest, symbol GQ, a supply of 10,000 and a mint price of 0), shows the result's checks, offers a first 1-NAND mint (TapeOut's app reportedly lists a processor only after one, a rule GateQuest has not verified) and prints the `pin-seeds` commands. Until the processor is pinned, the workshops say so and offer no publishing.
- The app's flow is one machine for every wallet transaction (`apps/web/lib/use-publish.ts`): idle, picking a wallet (EIP-6963), connecting, switching the wallet to chain 196, quoting, reviewing, quoting again right before the prompt (a change in fee or network sends the user back to the review), awaiting the signature, pending, confirming, done, or an error that says where it resumes; a transaction the wallet reported sending elsewhere goes through locating. A `PublishFlow` supplies the quote, transaction, confirmation and lookup: `tapeoutFlow` for a parent circuit, `createProcessorFlow` and `mintNandFlow` for the setup page. Every step starts in an event handler; the effects abort reads when the page goes away and pick up a sent transaction as the page shows. Once the wallet holds a transaction the machine cannot be reset until it has a receipt, or the publish RPC says it has no record of one the wallet sent elsewhere, so it is never forgotten and sent twice. A wallet that declines answers "Nothing was sent", and a transaction the wallet sent on another chain, or changed, is reported with its hash.
- Sent transactions survive a reload (`apps/web/lib/sent-transactions.ts`, localStorage key `gatequest:sent`): when the wallet returns a hash, the flow's recorder stores `{ kind, network, target, from, digest, txHash, quote }`, the quote with its bigints tagged. A tape-out's or a mint's record is dropped once a receipt has been read; a createCPU's is kept until a build pins the processor, so `/setup/processor` shows the processor it created, and its pin command, instead of offering to create another. As a page shows, it checks the record against what it would publish (a tape-out by processor and netlist digest, after decoding the stored bytes and checking their digest) and confirms it on the publish RPC with the restored quote before offering anything new.
- After a verified publish on X Layer, "Run on X Layer" drives the mission's machine from the new circuit (`CHAIN_USER_PUBLISHED`): each switch change is one `eval` of it, and the board keeps the draft. A guest can run a mission's prepublished parent the same way: the panel says "Prepublished demo composition", and the parent drives the machine only after its netlist, read back from X Layer, equals the pinned one, sits on GateQuest's processor and REFs exactly the curated modules the mission hands out. It is labelled `CHAIN_PARENT_REF_VERIFIED` only when every REF child has a pinned author other than the parent's; otherwise it runs as a REF composition under `CHAIN_REFERENCE`, with no cross-author claim. The module page `/m/<cpu>/<id>` applies the same rule (`apps/web/lib/author-verdict.ts`, shared by both) with the same pinned authors, the curated registry's and the prepublished parents', titles a prepublished parent "Prepublished demo composition", and lists each REF child's pinned author.
- Build-time settings, for development and tests only, are read once in `apps/web/lib/publish-config.ts`. `NEXT_PUBLIC_PUBLISH_TARGET_CPU` publishes to another registered processor than the pinned one. `NEXT_PUBLIC_PUBLISH_RPC_URL` sends quotes and confirmations to one endpoint; a loopback or private-network one, such as an anvil fork, also needs `NEXT_PUBLIC_PUBLISH_ALLOW_LOCAL_FORK=1`, the only way the app passes `allowLocalFork`. A setting that is set but malformed switches publishing off with the reason on screen. With a fork configured, the setup page, the publish entry and every wallet step show a "Local fork of X Layer" banner from the first step, results are never offered to run on X Layer, and nothing links to the explorer.
- Fork UI rehearsal (`tests/fork/ui-rehearsal.spec.ts`, run with `FORK_RPC=http://127.0.0.1:8717 pnpm exec playwright test -c playwright.fork.config.ts` against anvil behind `scripts/chain-spike/rpc-retry-proxy.mjs`): the app built twice into `apps/web/.next-fork`, `/setup/processor` and then the press mission's publish driven in Chromium, with a test wallet sending from an address anvil impersonates. In `evidence/chain/fork-ui-rehearsal-2026-10-20T02-02-13Z.json` (fork block 73,691,628, the run on the final code), `createCPU` with GateQuest's terms used 740,476 gas, the first mint 137,699 and the press parent, the processor's first circuit, 267,899, all three verified with every check passing, and the browser sent nothing to X Layer's own endpoints. The two runs before it (`…T01-50-16Z.json`, `…T01-59-51Z.json`) measured the same gas on earlier code. The first run (`…T01-44-38Z.json`) stopped when its first quote on the cold fork took longer than the browser's 10 s per read; the rehearsal now presses Check again when that happens, as a user would, and records it.
- TapeOut's web client (checked 2026-10-18) tells users that sub-circuits are read from BNB Chain only and that a circuit can go to X Layer only if it references no sub-circuit. The X Layer contracts themselves accept REF parents (fork-verified, and on mainnet: Cerebr #37). GateQuest reads REF children from chain 196.

## End-to-end tests

`pnpm test:e2e` builds the app twice and serves both with `next start`. The `chromium` project runs against `.next`, the real build, which pins no processor yet. The `seeded` project (`tests/e2e/seeded/`) runs against `.next-e2e` (`pnpm --filter @gatequest/web build:e2e`), whose `next.config.ts` replaces `gatequest.generated.json` with `tests/e2e/data/gatequest-seeds.json` through a Turbopack loader (`GATEQUEST_E2E_SEEDS`; refused for `.next`). That file is a synthetic GateQuest processor and two seeded parents, held to the seeds schema by `gatequest.test.ts`, so a learner can publish to the pinned processor and a guest can run its parents. `GATEQUEST_DIST_DIR` names the folder of any build but the deployed one, for `next build` and `next start` alike.

`tests/e2e/fake-chain.ts` answers every X Layer RPC from `fake-tapeout.ts`, an in-memory TapeOut deployment: the factory and beacons at their pinned implementations, the real proxy and implementation code (so code hashes match the pins), every curated circuit, the seeded processor and parents, and whatever a test's wallet sends, which is mined at once with receipts and logs. Reads take a block, so a confirmation's reads at the receipt's block and the block before see what X Layer would. `fake-wallet.ts` announces a wallet over EIP-6963 on every page of a test that asks for one; the test decides its account, chain, approvals and declines, and holds a prompt open to look at the page while it waits.

## Data and persistence (P0)

There is no database in P0. Guest drafts live in `localStorage` with explicit export. Share links carry the draft in the URL and are labelled `Shared link — offchain`. A published module's identity is its chain identity `(processor, circuitId)`, so `/m/<cpu>/<id>` loads straight from X Layer. The curated registry in `packages/content` adds names, categories and verification evidence, never outputs.

## Deviations from the PRD

- No `packages/ui`. Design tokens and primitives live in `apps/web` until a second consumer exists.
- No accounts, PostgreSQL or teacher studio in P0 (PRD marks them P1/P2).
