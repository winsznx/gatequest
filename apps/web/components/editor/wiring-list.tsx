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
import { memo, type ReactElement, useId, useMemo, useRef } from "react";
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
  sourceOptionsByInput,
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

interface SourceOption {
  key: string;
  label: string;
  source: PinRef;
}

interface Menu {
  input: PinRef;
  options: SourceOption[];
}

const NO_OPTIONS: readonly SourceOption[] = [];

interface SourceSelectProps {
  id: string;
  /** pinKey of the input this menu wires. */
  input: string;
  /** The current source's pinKey, or "" when the pin is not connected. */
  value: string;
  options: readonly SourceOption[];
  onChoose: (input: string, source: string) => void;
}

/**
 * One input's menu. A big board renders hundreds of these with thousands of options, and a
 * switch flip changes only the value pills beside them, so the menus skip that re-render.
 */
const SourceSelect = memo(function SourceSelect({
  id,
  input,
  value,
  options,
  onChoose,
}: SourceSelectProps): ReactElement {
  return (
    <select
      id={id}
      value={value}
      onChange={(event) => onChoose(input, event.target.value)}
      className={cx(
        "h-9 min-w-34 flex-1 rounded-control border bg-paper px-2 text-control max-sm:h-11",
        value === ""
          ? "border-caution-ink/50 text-graphite"
          : "border-rule text-ink",
      )}
    >
      <option value="">Not connected</option>
      {options.map((option) => (
        <option key={option.key} value={option.key}>
          {option.label}
        </option>
      ))}
    </select>
  );
});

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
  // Flipping a switch changes the evaluation but not the circuit, so the menus are reused.
  const menus = useMemo(() => {
    const byInput = new Map<string, Menu>();
    if (readOnly) return byInput;
    for (const node of circuit.nodes) {
      for (const pin of pinsOf(node).inputs) {
        const input = { node: node.id, pin };
        byInput.set(pinKey(input), { input, options: [] });
      }
    }
    for (const [key, sources] of sourceOptionsByInput(circuit)) {
      const menu = byInput.get(key);
      if (!menu) continue;
      menu.options = sources.map((source) => ({
        key: pinKey(source),
        label: sourceText(circuit, source),
        source,
      }));
    }
    return byInput;
  }, [circuit, readOnly]);

  function choose(input: string, value: string): void {
    const menu = menus.get(input);
    if (!menu) return;
    const source =
      value === ""
        ? null
        : (menu.options.find((option) => option.key === value)?.source ?? null);
    const command = rewireInput(circuit, menu.input, source);
    if (command) onCommand(command);
  }

  function remove(nodeId: NodeId): void {
    onRemoveNode(nodeId);
    headingRef.current?.focus();
  }

  return (
    <div className="@container absolute inset-0 overflow-y-auto px-4 py-4 sm:px-5">
      {/* Removing a part sends focus here, so it shows the focus ring like any control. */}
      <h3 ref={headingRef} tabIndex={-1} className="rounded-chip text-h3">
        Wiring list
      </h3>
      <p className="mt-1 max-w-measure text-meta text-graphite">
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
              {/* Two columns only once the list itself has room: in the narrow board column a select needs the width to show its source. */}
              <div className="mt-2 grid gap-2 @[34rem]:grid-cols-2">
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
                  return (
                    <div key={pin} className="flex items-center gap-2">
                      <label
                        htmlFor={id}
                        className="w-20 shrink-0 text-meta text-graphite"
                      >
                        <span className="sr-only">{label} </span>
                        {inputName(node, pin)}
                      </label>
                      <SourceSelect
                        id={id}
                        input={pinKey(ref)}
                        value={wire ? pinKey(wire.from) : ""}
                        options={menus.get(pinKey(ref))?.options ?? NO_OPTIONS}
                        onChoose={choose}
                      />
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
        <p className="mt-4 max-w-measure text-meta text-graphite">
          {readOnly
            ? "This circuit has no gates."
            : "No gates yet. Add one from the toolbar, then choose its inputs here."}
        </p>
      )}
    </div>
  );
}
