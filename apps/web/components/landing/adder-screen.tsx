"use client";

import {
  findSeededComposition,
  getModule,
  SEED_HOST,
} from "@gatequest/content";
import { type Bit, bitsToIndex, X_LAYER } from "@gatequest/tapeout";
import Link from "next/link";
import { type ReactElement, useState } from "react";
import { circuitPath } from "@/components/modules/circuit-target";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { HexValue } from "@/components/ui/hex-value";
import {
  SourceLabel,
  type SourceLabelKind,
} from "@/components/ui/source-label";
import { Switch } from "@/components/ui/switch";
import {
  type PassedSeed,
  useSeededParent,
} from "@/components/workshop/use-seeded-parent";
import { formatBlock } from "@/lib/machine-state";
import { useChainRead } from "@/lib/use-chain-read";
import { HEADLINE, LEAD, Screen } from "./screen";

const SEED = findSeededComposition("two-author-half-adder");
const XOR = getModule("xor-tapeout-1");
const AND = getModule("and-gatesmith-1");

/** What the lamps show and where that came from. */
interface Lamps {
  sum: Bit | null;
  carry: Bit | null;
  source: SourceLabelKind;
  note: string;
}

function sameBits(a: readonly Bit[], b: readonly Bit[]): boolean {
  return a.length === b.length && a.every((bit, i) => bit === b[i]);
}

/**
 * Screen 4. The prepublished two-author half adder: the parent holds nothing but REFs to an
 * XOR and an AND that two other addresses published. Before a run the lamps show a local
 * preview from those modules' tables; "Run on X Layer" reads the parent back, checks it
 * against the pinned seed, then evaluates it on X Layer for the switches on screen.
 */
export function AdderScreen(): ReactElement | null {
  const seeded = useSeededParent(SEED, { nIn: 2, nOut: 2 });
  const evaluation = useChainRead();
  const [bits, setBits] = useState<Bit[]>([1, 1]);
  const [running, setRunning] = useState<PassedSeed | null>(null);

  if (SEED === null) return null;
  const parent = SEED;
  const ref = { cpu: parent.cpu, id: BigInt(parent.circuitId) };

  function ask(next: readonly Bit[]): void {
    evaluation.request(ref, next, 2);
  }

  function flip(index: number): void {
    const next = bits.map((bit, i) => (i === index ? ((1 - bit) as Bit) : bit));
    setBits(next);
    if (running !== null) ask(next);
  }

  function run(): void {
    if (running !== null) {
      ask(bits);
      return;
    }
    seeded.run((verdict) => {
      setRunning(verdict);
      ask(bits);
    });
  }

  const lamps = lampsFor(bits, running, evaluation.read, seeded.check);
  const checking =
    seeded.check.status === "checking" || evaluation.read.status === "pending";

  return (
    <Screen labelledBy="adder-heading">
      <div className="grid gap-x-12 gap-y-[clamp(0.5rem,1.6svh,1rem)] lg:grid-cols-[minmax(0,5fr)_minmax(0,4fr)] lg:items-end">
        <h2 id="adder-heading" className={HEADLINE}>
          Two strangers' circuits. One working adder.
        </h2>
        <p className={cx(LEAD, "max-w-[30em]")}>
          Our parent circuit is nothing but calls to an XOR and an AND other
          people published.{" "}
          <Link
            href="/play/half-adder"
            className="text-ink underline decoration-rule underline-offset-4 hover:decoration-signal-hi-ink"
          >
            Publish your own from your wallet.
          </Link>
        </p>
      </div>

      <AdderDiagram bits={bits} lamps={lamps} />

      <div className="mt-[clamp(0.5rem,1.6svh,1rem)] flex flex-wrap items-center gap-x-5 gap-y-2">
        <Switch
          label="A"
          checked={bits[0] === 1}
          onCheckedChange={() => flip(0)}
        />
        <Switch
          label="B"
          checked={bits[1] === 1}
          onCheckedChange={() => flip(1)}
        />
        <Button
          variant="primary"
          loading={checking}
          loadingLabel="Reading from X Layer"
          onClick={run}
        >
          {running === null ? "Run on X Layer" : "Run again"}
        </Button>
        <div
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
          aria-live="polite"
        >
          <SourceLabel source={lamps.source} size="sm" />
          <span className="text-meta text-graphite">{lamps.note}</span>
        </div>
      </div>

      <dl className="mt-[clamp(0.75rem,2.4svh,1.75rem)] grid grid-cols-2 gap-x-6 gap-y-1.5 border-t border-rule pt-[clamp(0.5rem,1.6svh,1rem)] text-meta sm:grid-cols-[repeat(4,auto)] sm:justify-start">
        <div className="min-w-0">
          <dt className="text-graphite">Processor, {SEED_HOST.name}</dt>
          <dd>
            <HexValue
              value={parent.cpu}
              label="processor address"
              size="sm"
              href={X_LAYER.explorer.addressUrl(parent.cpu)}
            />
          </dd>
        </div>
        <div>
          <dt className="text-graphite">Circuit</dt>
          <dd>
            <Link
              href={circuitPath(parent.cpu, parent.circuitId)}
              className="font-mono text-ink underline decoration-rule underline-offset-4 hover:decoration-signal-hi-ink"
            >
              #{parent.circuitId}
            </Link>{" "}
            <a
              href={X_LAYER.explorer.txUrl(parent.tapeoutTx)}
              target="_blank"
              rel="noreferrer"
              className="text-graphite underline decoration-rule underline-offset-4 hover:text-ink"
            >
              on OKLink<span className="sr-only"> (opens in a new tab)</span>
            </a>
          </dd>
        </div>
        <AuthorCredit
          label={`XOR #${XOR.circuitId} by`}
          address={XOR.author?.address ?? null}
        />
        <AuthorCredit
          label={`AND #${AND.circuitId} by`}
          address={AND.author?.address ?? null}
        />
      </dl>
    </Screen>
  );
}

function AuthorCredit({
  label,
  address,
}: {
  label: string;
  address: `0x${string}` | null;
}): ReactElement {
  // On a phone the chips in the drawing already name both authors.
  return (
    <div className="min-w-0 max-sm:hidden">
      <dt className="text-graphite">{label}</dt>
      <dd>
        {address === null ? (
          <span className="text-graphite">not pinned</span>
        ) : (
          <HexValue
            value={address}
            label="author address"
            size="sm"
            href={X_LAYER.explorer.addressUrl(address)}
          />
        )}
      </dd>
    </div>
  );
}

function lampsFor(
  bits: readonly Bit[],
  running: PassedSeed | null,
  read: ReturnType<typeof useChainRead>["read"],
  check: ReturnType<typeof useSeededParent>["check"],
): Lamps {
  const row = bitsToIndex([...bits]);
  const local: Lamps = {
    sum: XOR.truthTable[row]?.[0] ?? null,
    carry: AND.truthTable[row]?.[0] ?? null,
    source: "LOCAL_REF_PREVIEW",
    note: "From the two modules' tables, in this browser.",
  };
  if (check.status === "checking") {
    return {
      ...local,
      source: "pending",
      note: "Reading the parent back from X Layer.",
    };
  }
  if (check.status === "unread") {
    return { ...local, source: "unavailable", note: check.message };
  }
  if (check.status === "refused") {
    return {
      ...local,
      source: "unavailable",
      note: "The circuit on X Layer is not the one GateQuest pinned, so it does not drive the lamps.",
    };
  }
  if (running === null) return local;
  if (read.status === "pending") {
    return {
      ...local,
      source: "pending",
      note: "Asking X Layer for these inputs.",
    };
  }
  if (read.status === "error") {
    return { ...local, source: "unavailable", note: read.message };
  }
  if (read.status !== "done" || !sameBits(read.inputs, bits)) return local;
  const [sum = null, carry = null] = read.evaluation.outputs;
  return {
    sum,
    carry,
    source:
      running.authors === "other-authors"
        ? "CHAIN_PARENT_REF_VERIFIED"
        : "CHAIN_REFERENCE",
    note: `At block ${formatBlock(read.evaluation.blockNumber)}, answered in ${Math.round(read.elapsedMs ?? 0).toLocaleString("en-US")} ms.`,
  };
}

/** A DIP chip in the diagram: dark body, legs, the module's name and who published it. */
function Chip({
  x,
  y,
  name,
  by,
}: {
  x: number;
  y: number;
  name: string;
  by: string;
}): ReactElement {
  const legs = [18, 42, 66, 90, 114];
  return (
    <g transform={`translate(${x} ${y})`}>
      {legs.map((lx) => (
        <g key={lx} className="fill-steel-deep">
          <rect x={lx} y={-7} width={8} height={7} />
          <rect x={lx} y={56} width={8} height={7} />
        </g>
      ))}
      <rect
        width={140}
        height={56}
        rx={5}
        className="fill-chip-body stroke-ink"
        strokeWidth={1.5}
      />
      <circle cx={128} cy={46} r={3} className="fill-chip-print/50" />
      <text x={16} y={26} className="fill-chip-print text-[17px] font-semibold">
        {name}
      </text>
      <text x={16} y={44} className="fill-chip-print/70 font-mono text-[11px]">
        {by}
      </text>
    </g>
  );
}

function Lamp({
  x,
  y,
  on,
  label,
  below,
}: {
  x: number;
  y: number;
  on: Bit | null;
  label: string;
  /** Writes the label under the lamp instead of beside it, for the narrow drawing. */
  below: boolean;
}): ReactElement {
  const value = on === null ? "?" : on === 1 ? "1 / ON" : "0 / OFF";
  return (
    <g>
      <circle
        cx={x}
        cy={y}
        r={17}
        className={cx(
          "stroke-ink transition-[fill] duration-300 motion-reduce:transition-none",
          on === 1
            ? "fill-signal-hi"
            : on === 0
              ? "fill-paper"
              : "fill-caution",
        )}
        strokeWidth={1.5}
      />
      <text
        x={below ? x : x + 30}
        y={below ? y + 38 : y - 2}
        textAnchor={below ? "middle" : "start"}
        className="fill-ink text-[16px] font-semibold"
      >
        {label}
      </text>
      <text
        x={below ? x : x + 30}
        y={below ? y + 56 : y + 16}
        textAnchor={below ? "middle" : "start"}
        className="fill-graphite font-mono text-[13px]"
      >
        {value}
      </text>
    </g>
  );
}

interface Layout {
  width: number;
  height: number;
  /** Left edge of the A and B boxes. */
  inX: number;
  chipX: number;
  xorY: number;
  andY: number;
  parent: { x: number; y: number; width: number; height: number };
  parentLabel: string;
  lampX: number;
  lampLabelsBelow: boolean;
}

const BOX_W = 64;
const CHIP_W = 140;

function Diagram({
  layout,
  a,
  b,
  lamps,
  className,
}: {
  layout: Layout;
  a: Bit;
  b: Bit;
  lamps: Lamps;
  className: string;
}): ReactElement {
  const { inX, chipX, xorY, andY, parent, lampX } = layout;
  const wire = (on: boolean): string =>
    cx(
      "fill-none transition-[stroke] duration-300 motion-reduce:transition-none",
      on ? "stroke-signal-hi" : "stroke-signal-lo",
    );
  const out = inX + BOX_W;
  const span = chipX - out;
  const trunkA = Math.round(out + span * 0.3);
  const trunkB = Math.round(out + span * 0.6);
  const aY = xorY + 14;
  const bY = andY + 42;
  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className={className}
      aria-hidden="true"
    >
      <g strokeWidth={3}>
        <path
          d={`M${out} ${aY}H${chipX}M${trunkA} ${aY}V${andY + 14}H${chipX}`}
          className={wire(a === 1)}
        />
        <path
          d={`M${out} ${bY}H${chipX}M${trunkB} ${bY}V${xorY + 42}H${chipX}`}
          className={wire(b === 1)}
        />
        <path
          d={`M${chipX + CHIP_W} ${xorY + 28}H${lampX - 17}`}
          className={wire(lamps.sum === 1)}
        />
        <path
          d={`M${chipX + CHIP_W} ${andY + 28}H${lampX - 17}`}
          className={wire(lamps.carry === 1)}
        />
      </g>
      <g className="fill-ink">
        <circle cx={trunkA} cy={aY} r={4} />
        <circle cx={trunkB} cy={bY} r={4} />
      </g>
      {(
        [
          ["A", a, aY],
          ["B", b, bY],
        ] as const
      ).map(([name, bit, y]) => (
        <g key={name}>
          <rect
            x={inX}
            y={y - 20}
            width={BOX_W}
            height={40}
            rx={6}
            className="fill-tray stroke-ink"
            strokeWidth={1.5}
          />
          <text
            x={inX + BOX_W / 2}
            y={y + 6}
            textAnchor="middle"
            className="fill-ink font-mono text-[16px]"
          >
            {name}={bit}
          </text>
        </g>
      ))}
      <rect
        x={parent.x}
        y={parent.y}
        width={parent.width}
        height={parent.height}
        rx={12}
        className="fill-none stroke-ink"
        strokeWidth={1.5}
        strokeDasharray="6 5"
      />
      <text
        x={parent.x + 16}
        y={parent.y + 26}
        className="fill-graphite text-[14px]"
      >
        {layout.parentLabel}
      </text>
      <Chip
        x={chipX}
        y={xorY}
        name={`XOR #${XOR.circuitId}`}
        by={`by ${shortHex(XOR.author?.address)}`}
      />
      <Chip
        x={chipX}
        y={andY}
        name={`AND #${AND.circuitId}`}
        by={`by ${shortHex(AND.author?.address)}`}
      />
      <Lamp
        x={lampX}
        y={xorY + 28}
        on={lamps.sum}
        label="Sum"
        below={layout.lampLabelsBelow}
      />
      <Lamp
        x={lampX}
        y={andY + 28}
        on={lamps.carry}
        label="Carry"
        below={layout.lampLabelsBelow}
      />
    </svg>
  );
}

function shortHex(address: string | undefined): string {
  return address === undefined
    ? "author not pinned"
    : `${address.slice(0, 6)}…${address.slice(-4)}`;
}

const WIDE: Layout = {
  width: 960,
  height: 300,
  inX: 150,
  chipX: 420,
  xorY: 82,
  andY: 192,
  parent: { x: 290, y: 36, width: 440, height: 244 },
  parentLabel: `Parent #${SEED?.circuitId ?? ""} on ${SEED_HOST.name}: two REFs, no gates of its own`,
  lampX: 800,
  lampLabelsBelow: false,
};

const NARROW: Layout = {
  width: 400,
  height: 330,
  inX: 4,
  chipX: 140,
  xorY: 78,
  andY: 206,
  parent: { x: 100, y: 30, width: 220, height: 292 },
  parentLabel: `Parent #${SEED?.circuitId ?? ""}, two REFs`,
  lampX: 362,
  lampLabelsBelow: true,
};

function AdderDiagram({
  bits,
  lamps,
}: {
  bits: readonly Bit[];
  lamps: Lamps;
}): ReactElement {
  const [a = 0, b = 0] = bits;
  return (
    <figure
      role="img"
      aria-label={`Inputs A=${a} and B=${b} feed the XOR published by ${shortHex(XOR.author?.address)} and the AND published by ${shortHex(AND.author?.address)}, both inside parent circuit #${SEED?.circuitId ?? ""}. Sum is ${lamps.sum ?? "unknown"}, Carry is ${lamps.carry ?? "unknown"}.`}
      className="mt-[clamp(0.75rem,2.6svh,2rem)] flex justify-center overflow-hidden rounded-panel border border-rule bg-paper"
    >
      <Diagram
        layout={WIDE}
        a={a}
        b={b}
        lamps={lamps}
        className="block h-auto max-h-[38svh] w-full max-md:hidden"
      />
      <Diagram
        layout={NARROW}
        a={a}
        b={b}
        lamps={lamps}
        className="block h-auto max-h-[29svh] w-full md:hidden"
      />
    </figure>
  );
}
