import type {
  Circuit,
  CircuitNode,
  Command,
  Evaluation,
  NodeId,
  PinName,
  PinRef,
} from "@gatequest/logic";
import { nodeLabel, pinKey, pinsOf } from "@gatequest/logic";
import { type ReactElement, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { ValuePill } from "@/components/ui/value-pill";
import {
  displayOrder,
  findNode,
  pinLabel,
  pinShortName,
  rewireInput,
  sourceLabel,
  sourceOptions,
  wireInto,
} from "@/lib/editor-model";
import type { PinValues } from "./node-view";

interface WiringListProps {
  circuit: Circuit;
  evaluation: Evaluation | null;
  readOnly: boolean;
  lockedNodeIds: ReadonlySet<NodeId>;
  highlightNodeIds: ReadonlySet<NodeId>;
  onCommand: (command: Command) => void;
  onRemoveNode: (nodeId: NodeId) => void;
}

function inputName(node: CircuitNode, pin: PinName): string {
  return node.kind === "OUTPUT" ? "Input" : `Input ${pinShortName(node, pin)}`;
}

function sourceText(circuit: Circuit, source: PinRef): string {
  const node = findNode(circuit, source.node);
  return node ? sourceLabel(node, source.pin) : source.node;
}

function readValue(values: PinValues, pin: PinRef): 0 | 1 | null {
  return values?.[pinKey(pin)] ?? null;
}

/**
 * The board as a list: every input pin is a menu of the outputs that may drive
 * it, so a circuit can be wired completely without pointing or dragging.
 */
export function WiringList({
  circuit,
  evaluation,
  readOnly,
  lockedNodeIds,
  highlightNodeIds,
  onCommand,
  onRemoveNode,
}: WiringListProps): ReactElement {
  const idBase = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const values: PinValues = evaluation?.pins ?? null;
  const ordered = displayOrder(circuit);
  const inputs = ordered.filter((node) => node.kind === "INPUT");
  const parts = ordered.filter((node) => pinsOf(node).inputs.length > 0);
  const hasGates = ordered.some(
    (node) => node.kind === "NAND" || node.kind === "MODULE",
  );

  function choose(
    input: PinRef,
    value: string,
    options: readonly PinRef[],
  ): void {
    const source =
      value === ""
        ? null
        : (options.find((option) => pinKey(option) === value) ?? null);
    const command = rewireInput(circuit, input, source);
    if (command) onCommand(command);
  }

  function remove(nodeId: NodeId): void {
    onRemoveNode(nodeId);
    headingRef.current?.focus();
  }

  return (
    <div className="absolute inset-0 overflow-y-auto px-4 py-4 sm:px-5">
      <h3 ref={headingRef} tabIndex={-1} className="text-h3 outline-none">
        Wiring list
      </h3>
      <p className="mt-1 max-w-prose text-meta text-graphite">
        {readOnly
          ? "Each input shows the output that drives it."
          : "Each input lists the outputs that can drive it. Choosing one replaces its current wire."}
      </p>

      {inputs.length > 0 && (
        <ul aria-label="Circuit inputs" className="mt-4 flex flex-wrap gap-2">
          {inputs.map((node) => (
            <li
              key={node.id}
              className="inline-flex items-center gap-2 rounded-control border border-rule bg-tray px-2.5 py-1 text-control"
            >
              {nodeLabel(node)}
              {values !== null &&
                pinsOf(node).outputs.map((pin) => (
                  <ValuePill
                    key={pin}
                    size="sm"
                    value={readValue(values, { node: node.id, pin })}
                  />
                ))}
            </li>
          ))}
        </ul>
      )}

      <ol className="mt-4 divide-y divide-rule border-rule border-y">
        {parts.map((node) => {
          const label = nodeLabel(node);
          const outputs = pinsOf(node).outputs;
          return (
            <li key={node.id} className="py-3">
              <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium">{label}</span>
                {node.kind === "MODULE" && (
                  <span className="font-mono text-meta-sm text-graphite">
                    #{node.module.circuitId}
                  </span>
                )}
                {highlightNodeIds.has(node.id) && (
                  <span className="text-meta-sm text-caution-ink">
                    Highlighted
                  </span>
                )}
                {values !== null &&
                  outputs.map((pin) => (
                    <span
                      key={pin}
                      className="inline-flex items-center gap-1 text-meta-sm text-graphite"
                    >
                      {outputs.length > 1 ? pinShortName(node, pin) : "Output"}
                      <ValuePill
                        size="sm"
                        value={readValue(values, { node: node.id, pin })}
                        label={pinLabel(node, pin)}
                      />
                    </span>
                  ))}
                {!readOnly && !lockedNodeIds.has(node.id) && (
                  <Button
                    size="sm"
                    variant="quiet"
                    className="ml-auto"
                    aria-label={`Remove ${label}`}
                    onClick={() => remove(node.id)}
                  >
                    Remove
                  </Button>
                )}
              </div>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {pinsOf(node).inputs.map((pin) => {
                  const ref: PinRef = { node: node.id, pin };
                  const wire = wireInto(circuit, ref);
                  const id = `${idBase}-${node.id}-${pin}`;
                  const value =
                    values === null ? null : (
                      <ValuePill
                        size="sm"
                        value={readValue(values, ref)}
                        label={pinLabel(node, pin)}
                      />
                    );
                  if (readOnly) {
                    return (
                      <p
                        key={pin}
                        className="flex items-center gap-2 text-control"
                      >
                        <span className="w-20 shrink-0 text-meta text-graphite">
                          {inputName(node, pin)}
                        </span>
                        <span className="min-w-0 flex-1 truncate">
                          {wire
                            ? sourceText(circuit, wire.from)
                            : "Not connected"}
                        </span>
                        {value}
                      </p>
                    );
                  }
                  const options = sourceOptions(circuit, ref);
                  return (
                    <div key={pin} className="flex items-center gap-2">
                      <label
                        htmlFor={id}
                        className="w-20 shrink-0 text-meta text-graphite"
                      >
                        <span className="sr-only">{label} </span>
                        {inputName(node, pin)}
                      </label>
                      <select
                        id={id}
                        value={wire ? pinKey(wire.from) : ""}
                        onChange={(event) =>
                          choose(ref, event.target.value, options)
                        }
                        className={cx(
                          "h-9 min-w-0 flex-1 rounded-control border bg-paper px-2 text-control",
                          wire
                            ? "border-rule text-ink"
                            : "border-caution-ink/50 text-graphite",
                        )}
                      >
                        <option value="">Not connected</option>
                        {options.map((option) => (
                          <option key={pinKey(option)} value={pinKey(option)}>
                            {sourceText(circuit, option)}
                          </option>
                        ))}
                      </select>
                      {value}
                    </div>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ol>

      {!hasGates && (
        <p className="mt-4 max-w-prose text-meta text-graphite">
          {readOnly
            ? "This circuit has no gates."
            : "No gates yet. Add one from the toolbar, then choose its inputs here."}
        </p>
      )}
    </div>
  );
}
