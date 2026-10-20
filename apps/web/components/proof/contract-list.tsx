import { X_LAYER } from "@gatequest/tapeout";
import type { ReactElement } from "react";
import { HexValue } from "@/components/ui/hex-value";
import type { DeployedContract } from "./deployment";

export function ContractList({
  contracts,
}: {
  contracts: readonly DeployedContract[];
}): ReactElement {
  return (
    <dl className="divide-y divide-rule rounded-panel border border-rule bg-paper">
      {contracts.map((contract) => (
        <div
          key={contract.id}
          className="grid gap-x-6 gap-y-1.5 p-4 md:grid-cols-[14rem_12rem_minmax(0,1fr)] md:items-baseline"
        >
          <dt className="text-control text-ink">{contract.name}</dt>
          <dd>
            <HexValue
              value={contract.address}
              label={`${contract.name.toLowerCase()} address`}
              href={X_LAYER.explorer.addressUrl(contract.address)}
            />
          </dd>
          <dd className="max-w-measure text-meta text-graphite">
            {contract.role}
          </dd>
        </div>
      ))}
    </dl>
  );
}
