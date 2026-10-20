import type { CuratedModule } from "@gatequest/content";
import type { ReactElement } from "react";
import { circuitKey } from "./circuit-target";
import { ModuleEntry } from "./module-entry";
import { type FilterableEntry, ModuleFilter } from "./module-filter";

export interface ModuleLibraryProps {
  modules: readonly CuratedModule[];
}

/**
 * The curated modules in their three groups, narrowed by what they compute. Each entry is
 * rendered here, on the server, and only the filter runs in the browser, so the page ships
 * none of the X Layer reader: nothing on it reads the chain.
 */
export function ModuleLibrary({ modules }: ModuleLibraryProps): ReactElement {
  const byKey = new Map(
    modules.map((module) => [circuitKey(module.cpu, module.circuitId), module]),
  );
  const entries: FilterableEntry[] = modules.map((module) => ({
    key: module.key,
    function: module.function,
    category: module.category,
    content: <ModuleEntry module={module} byKey={byKey} />,
  }));
  return <ModuleFilter entries={entries} />;
}
