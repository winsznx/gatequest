import {
  type Address,
  type CircuitInfo,
  indexToBits,
  packBits,
  X_LAYER,
} from "@gatequest/tapeout";
import type { ReactElement, ReactNode } from "react";
import { formatBlock } from "@/components/machine/format";
import { CopyButton } from "@/components/ui/copy-button";
import { Panel } from "@/components/ui/panel";
import type { ChainTable } from "@/lib/use-chain-read";
import { MAX_TABLE_INPUTS, type ReadStep } from "./use-circuit-reads";

interface Command {
  id: string;
  title: string;
  command: string;
  note?: ReactNode;
}

function CommandBlock({ title, command, note }: Command): ReactElement {
  return (
    <div>
      <p className="text-meta text-ink">{title}</p>
      <div className="mt-1.5 flex items-start gap-2">
        <pre className="min-w-0 flex-1 overflow-x-auto rounded-control border border-rule bg-tray px-3 py-2 font-mono text-meta-sm text-ink">
          <code>{command}</code>
        </pre>
        <CopyButton value={command} label={`${title} command`} />
      </div>
      {note ? <p className="mt-1.5 text-meta text-graphite">{note}</p> : null}
    </div>
  );
}

export interface ReproducePanelProps {
  cpu: Address;
  circuitId: string;
  info: ReadStep<CircuitInfo>;
  table: ChainTable;
  className?: string;
}

/** Foundry cast commands that repeat this page's reads, pinned to the block it read at when known. */
export function ReproducePanel({
  cpu,
  circuitId,
  info,
  table,
  className,
}: ReproducePanelProps): ReactElement {
  const firstRow = table.status === "done" ? table.rows[0] : undefined;
  const rpcUrl = firstRow?.rpcUrl ?? X_LAYER.rpcUrls[0];
  const commands: Command[] = [
    {
      id: "circuit-info",
      title: "circuitInfo: inputs, outputs, state bits and gates",
      command: `cast call ${cpu} "circuitInfo(uint256)(uint32,uint32,uint32,uint32)" ${circuitId} --rpc-url ${rpcUrl}`,
    },
    {
      id: "netlist",
      title: "netlist: the TAP-02 bytes",
      command: `cast call ${cpu} "netlist(uint256)(bytes)" ${circuitId} --rpc-url ${rpcUrl}`,
    },
  ];
  if (
    info.status === "done" &&
    info.value.nState === 0 &&
    info.value.nIn <= MAX_TABLE_INPUTS
  ) {
    const packed = packBits(indexToBits(0, info.value.nIn));
    const block = firstRow ? ` --block ${firstRow.blockNumber}` : "";
    commands.push({
      id: "eval",
      title: "eval of row 0, every input 0",
      command: `cast call ${cpu} "eval(uint256,bytes)(bytes)" ${circuitId} ${packed} --rpc-url ${rpcUrl}${block}`,
      note: firstRow ? (
        <>
          X Layer returned{" "}
          <span className="font-mono text-ink">{firstRow.packedOutput}</span>{" "}
          for this row at block{" "}
          <span className="font-mono text-ink">
            {formatBlock(firstRow.blockNumber)}
          </span>
          .
        </>
      ) : undefined,
    });
  }
  return (
    <Panel
      title="Reproduce"
      description="Repeat these reads with Foundry's cast against the same RPC."
      className={className}
    >
      <div className="space-y-4">
        {commands.map((command) => (
          <CommandBlock key={command.id} {...command} />
        ))}
      </div>
    </Panel>
  );
}
