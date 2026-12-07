import {
  type CuratedModule,
  findSeededComposition,
  getModule,
  SEED_HOST,
} from "@gatequest/content";
import { type Address, X_LAYER } from "@gatequest/tapeout";
import Link from "next/link";
import type { ReactElement } from "react";
import { circuitPath } from "@/components/modules/circuit-target";
import { HexValue } from "@/components/ui/hex-value";
import {
  SourceLabel,
  type SourceLabelKind,
} from "@/components/ui/source-label";
import { HEADLINE, LEAD, Screen } from "./screen";

const LABELS: readonly { source: SourceLabelKind; line: string }[] = [
  {
    source: "LOCAL_DRAFT",
    line: "Your own wiring, worked out in this browser. Instant, and on no chain.",
  },
  {
    source: "CHAIN_REFERENCE",
    line: "What an X Layer RPC returned for a published circuit, with the block it ran at.",
  },
  {
    source: "CHAIN_PARENT_REF_VERIFIED",
    line: "A published circuit that calls other authors' circuits by REF, read back and run on X Layer.",
  },
];

interface Row {
  name: string;
  cpu: Address;
  cpuName: string;
  id: string;
}

function moduleRow(module: CuratedModule): Row {
  return {
    name: module.label,
    cpu: module.cpu,
    cpuName: module.cpuName,
    id: String(module.circuitId),
  };
}

const ADDER = findSeededComposition("two-author-half-adder");

const ROWS: readonly Row[] = [
  moduleRow(getModule("and-gatesmith-1")),
  moduleRow(getModule("xor-tapeout-1")),
  ...(ADDER === null
    ? []
    : [
        {
          name: "Half adder (parent)",
          cpu: ADDER.cpu,
          cpuName: SEED_HOST.name,
          id: ADDER.circuitId,
        },
      ]),
];

/** Screen 5. The three labels on the left; the circuits behind them, with explorer links, on the right. */
export function SourcesScreen(): ReactElement {
  return (
    <Screen labelledBy="sources-heading">
      <div className="grid items-center gap-x-[clamp(2rem,5vw,5rem)] gap-y-[clamp(1rem,3svh,2rem)] lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div>
          <h2 id="sources-heading" className={HEADLINE}>
            Every answer says where it came from.
          </h2>
          <ul className="mt-[clamp(1rem,3.5svh,2.5rem)] grid gap-[clamp(0.75rem,2.4svh,1.5rem)]">
            {LABELS.map((label) => (
              <li key={label.source} className="grid gap-1.5">
                <SourceLabel
                  source={label.source}
                  className="w-fit text-control"
                />
                <p
                  className={`${LEAD} max-w-[30em] !text-[clamp(0.9375rem,0.9rem+0.25vw,1.125rem)]`}
                >
                  {label.line}
                </p>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <table className="w-full text-left text-meta">
            <caption className="mb-2 text-left text-control text-ink">
              Circuits on X Layer mainnet this site runs
            </caption>
            <thead>
              <tr className="border-b border-rule text-graphite">
                <th scope="col" className="py-2 pr-3 font-normal">
                  Circuit
                </th>
                <th scope="col" className="py-2 pr-3 font-normal">
                  Processor
                </th>
                <th scope="col" className="py-2 font-normal">
                  Address
                </th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => (
                <tr
                  key={`${row.cpu}${row.id}`}
                  className="border-b border-rule"
                >
                  <td className="py-[clamp(0.4rem,1.4svh,0.8rem)] pr-3">
                    <Link
                      href={circuitPath(row.cpu, row.id)}
                      className="text-ink underline decoration-rule underline-offset-4 hover:decoration-signal-hi-ink"
                    >
                      {row.name} #{row.id}
                    </Link>
                  </td>
                  <td className="pr-3 text-ink">{row.cpuName}</td>
                  <td className="whitespace-nowrap">
                    <HexValue
                      value={row.cpu}
                      label="processor address"
                      size="sm"
                      copy={false}
                      href={X_LAYER.explorer.addressUrl(row.cpu)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Link
            href="/proof"
            className="mt-[clamp(0.75rem,2.4svh,1.5rem)] inline-flex min-h-11 items-center text-control text-signal-hi-ink underline decoration-signal-hi-ink/40 underline-offset-4 hover:decoration-signal-hi-ink"
          >
            Check every read
          </Link>
        </div>
      </div>
    </Screen>
  );
}
