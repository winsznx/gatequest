"use client";

import type {
  Circuit,
  CircuitNode,
  Command,
  Evaluation,
  ModuleBinding,
  NodeId,
  PinRef,
  Point,
} from "@gatequest/logic";
import { nodeLabel, pinsOf } from "@gatequest/logic";
import {
  type KeyboardEvent,
  type ReactElement,
  useId,
  useRef,
  useState,
} from "react";
import { cx } from "@/components/ui/class-names";
import {
  circuitBounds,
  FIT_LEGIBLE_SCALE,
  fitViewBox,
  nodeFootprint,
  offViewSentence,
  offViewSide,
  type Rect,
  zoomViewBox,
} from "@/lib/editor-geometry";
import {
  type AddNodeCommand,
  addModuleCommand,
  addNandCommand,
  clearPinCommand,
  connectPins,
  findNode,
  pinDirectionOf,
  pinRefLabel,
  samePin,
  wireInto,
  wiresAt,
} from "@/lib/editor-model";
import { useElementSize } from "@/lib/use-element-size";
import { ConnectNotice, type EditorNotice } from "./connect-notice";
import {
  EditorCanvas,
  type EditorSelection,
  type ViewUpdate,
} from "./editor-canvas";
import {
  type DeleteAction,
  EditorToolbar,
  ZoomControls,
} from "./editor-toolbar";
import { WiringList } from "./wiring-list";

export interface CircuitEditorPalette {
  nand: boolean;
  modules: ModuleBinding[];
}

export interface CircuitEditorProps {
  circuit: Circuit;
  evaluation: Evaluation | null;
  onCommand: (command: Command) => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  palette: CircuitEditorPalette;
  readOnly?: boolean;
  /** Parts that cannot be deleted, such as a mission's input and output terminals. */
  lockedNodeIds?: string[];
  highlightNodeIds?: string[];
  className?: string;
}

const ZOOM_STEP = 1.25;

/**
 * Motion the editor owns. Shipped as a hoisted, de-duplicated <style> so the
 * component carries its own keyframes. The pulse and the notice entrance both
 * collapse to nothing under prefers-reduced-motion (globals.css shortens every
 * animation, and --dur-pulse drops to 0ms).
 */
const EDITOR_STYLES = `
@keyframes gq-wire-pulse {
  from { stroke-dashoffset: 0.2; opacity: 1; }
  to { stroke-dashoffset: -1; opacity: 0.8; }
}
.gq-wire-pulse {
  stroke-dasharray: 0.2 1.2;
  stroke-dashoffset: -1;
  opacity: 0;
  animation: gq-wire-pulse var(--dur-pulse, 250ms) ease-out;
}
@keyframes gq-notice-in {
  from { opacity: 0; transform: translateY(6px); }
}
.gq-notice {
  animation: gq-notice-in 160ms cubic-bezier(0.2, 0, 0, 1);
}
.gq-lifted {
  filter: drop-shadow(0 10px 12px var(--lift-drop-shadow));
}
@media (prefers-reduced-motion: reduce) {
  .gq-wire-pulse, .gq-notice { animation: none; }
}
`;

function describeDelete(
  circuit: Circuit,
  selection: EditorSelection,
  locked: ReadonlySet<NodeId>,
): DeleteAction {
  if (selection?.kind === "wire") {
    return { enabled: true, label: "Delete wire", hint: "Delete wire" };
  }
  const node = selection ? findNode(circuit, selection.id) : undefined;
  if (!node) {
    return {
      enabled: false,
      label: "Delete",
      hint: "Select a part or wire to delete it",
    };
  }
  const name = nodeLabel(node);
  return locked.has(node.id)
    ? {
        enabled: false,
        label: `Delete ${name}`,
        hint: `${name} belongs to the mission and stays on the board`,
      }
    : { enabled: true, label: `Delete ${name}`, hint: `Delete ${name}` };
}

function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

/**
 * The wiring board. A controlled view over a Circuit: every edit leaves as a
 * Command through onCommand, and selection, the picked pin, the view and list
 * mode are the only state kept here.
 */
export function CircuitEditor({
  circuit,
  evaluation,
  onCommand,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  palette,
  readOnly = false,
  lockedNodeIds = [],
  highlightNodeIds = [],
  className,
}: CircuitEditorProps): ReactElement {
  const helpId = useId();
  const svgRef = useRef<SVGSVGElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const boardSize = useElementSize(boardRef);
  const [selection, setSelection] = useState<EditorSelection>(null);
  const [pending, setPending] = useState<PinRef | null>(null);
  /** null follows the circuit (fit to content); a rect is a view the user has moved. */
  const [pinnedView, setPinnedView] = useState<Rect | null>(null);
  const [listMode, setListMode] = useState(false);
  const [notice, setNotice] = useState<EditorNotice | null>(null);
  const [status, setStatus] = useState<{ id: number; text: string } | null>(
    null,
  );

  const locked = new Set(lockedNodeIds);
  const highlighted = new Set(highlightNodeIds);
  const bounds = circuitBounds(circuit.nodes);
  // Following the circuit never shrinks labels below legible; on a phone that
  // means the inputs are in view and the rest is a pan away.
  const followed = fitViewBox(bounds, boardSize, FIT_LEGIBLE_SCALE);
  const view = pinnedView ?? followed;
  // A wide board at a legible scale can leave a terminal, such as the gate, out of sight.
  const offView =
    boardSize === null || listMode
      ? []
      : circuit.nodes.flatMap((node) => {
          if (node.kind !== "INPUT" && node.kind !== "OUTPUT") return [];
          const side = offViewSide(nodeFootprint(node), view);
          return side === null ? [] : [{ label: nodeLabel(node), side }];
        });

  // Undo can take away what the selection or the picked pin points at.
  const liveSelection: EditorSelection =
    selection?.kind === "node" && findNode(circuit, selection.id)
      ? selection
      : selection?.kind === "wire" &&
          circuit.wires.some((wire) => wire.id === selection.id)
        ? selection
        : null;
  const livePending =
    !readOnly &&
    pending !== null &&
    pinDirectionOf(circuit, pending) !== undefined
      ? pending
      : null;

  function announce(text: string): void {
    setStatus((previous) => ({ id: (previous?.id ?? 0) + 1, text }));
  }

  function showNotice(
    message: string,
    tone: EditorNotice["tone"] = "caution",
  ): void {
    setNotice((previous) => ({ id: (previous?.id ?? 0) + 1, message, tone }));
  }

  function changeView(update: ViewUpdate): void {
    setPinnedView((current) => update(current ?? followed));
  }

  function zoomBy(factor: number): void {
    changeView((current) => zoomViewBox(current, factor));
  }

  /** Shows every part. Where that is also the legible view, the board goes back to following the circuit. */
  function fitCircuit(): void {
    const whole = fitViewBox(bounds, boardSize);
    const same =
      whole.x === followed.x &&
      whole.y === followed.y &&
      whole.width === followed.width &&
      whole.height === followed.height;
    setPinnedView(same ? null : whole);
  }

  function pick(pin: PinRef): void {
    setPending(pin);
    const wanted =
      pinDirectionOf(circuit, pin) === "out" ? "an input" : "an output";
    announce(
      `${pinRefLabel(circuit, pin)} picked. Choose ${wanted} pin to connect it to.`,
    );
  }

  function cancelPending(): void {
    if (livePending === null) return;
    setPending(null);
    announce("Connection cancelled.");
  }

  function connect(a: PinRef, b: PinRef): void {
    const attempt = connectPins(circuit, a, b);
    if (!attempt.ok) {
      showNotice(attempt.reason);
      return;
    }
    onCommand(attempt.command);
    setPending(null);
    announce(
      `Connected ${pinRefLabel(circuit, attempt.from)} to ${pinRefLabel(circuit, attempt.to)}.`,
    );
  }

  function handlePinPress(pin: PinRef): void {
    if (readOnly) return;
    if (livePending === null) {
      const wire =
        pinDirectionOf(circuit, pin) === "in"
          ? wireInto(circuit, pin)
          : undefined;
      if (wire) {
        setSelection({ kind: "wire", id: wire.id });
        announce(
          `Wire from ${pinRefLabel(circuit, wire.from)} selected. Press Delete to remove it.`,
        );
        return;
      }
      pick(pin);
      return;
    }
    if (samePin(livePending, pin)) {
      cancelPending();
      return;
    }
    if (pinDirectionOf(circuit, livePending) === pinDirectionOf(circuit, pin)) {
      pick(pin);
      return;
    }
    connect(livePending, pin);
  }

  function handlePinDrop(from: PinRef, to: PinRef): void {
    if (!readOnly) connect(from, to);
  }

  function handlePinClear(pin: PinRef): void {
    if (readOnly) return;
    const label = pinRefLabel(circuit, pin);
    const count = wiresAt(circuit, pin).length;
    const command = clearPinCommand(circuit, pin);
    if (command === null) {
      announce(`${label} has no wires.`);
      return;
    }
    onCommand(command);
    setSelection(null);
    announce(
      count === 1
        ? `Removed the wire on ${label}.`
        : `Removed ${count} wires on ${label}.`,
    );
  }

  /** A tap on a part while a pin is picked wires it to the part's one sensible pin. */
  function connectToPart(node: CircuitNode, picked: PinRef): void {
    const side =
      pinDirectionOf(circuit, picked) === "out" ? "inputs" : "outputs";
    const candidates = pinsOf(node)[side].map((pin) => ({
      node: node.id,
      pin,
    }));
    const attempts = candidates.map((pin) => ({
      pin,
      attempt: connectPins(circuit, picked, pin),
    }));
    const open = attempts.filter(({ attempt }) => attempt.ok);
    const [first] = open;
    // NAND inputs are interchangeable, so the first free one is as good as any.
    if (first && (open.length === 1 || node.kind === "NAND")) {
      connect(picked, first.pin);
      return;
    }
    if (open.length > 1) {
      showNotice(`Pick one of the ${nodeLabel(node)} pins.`, "info");
      return;
    }
    const refusal = attempts
      .map(({ attempt }) => attempt)
      .find((attempt) => !attempt.ok);
    showNotice(
      refusal && !refusal.ok
        ? refusal.reason
        : `${nodeLabel(node)} has no ${side} to connect.`,
    );
  }

  function handleNodePress(nodeId: NodeId, via: "pointer" | "keyboard"): void {
    if (readOnly) return;
    const node = findNode(circuit, nodeId);
    if (!node) return;
    if (livePending !== null) {
      connectToPart(node, livePending);
      return;
    }
    setSelection({ kind: "node", id: nodeId });
    if (via === "pointer") return;
    const { inputs, outputs } = pinsOf(node);
    const [output] = outputs;
    const [input] = inputs;
    if (outputs.length === 1 && output)
      handlePinPress({ node: nodeId, pin: output });
    else if (outputs.length === 0 && inputs.length === 1 && input)
      handlePinPress({ node: nodeId, pin: input });
    else announce(`Choose one of the ${nodeLabel(node)} pins.`);
  }

  function handleNodeMove(nodeId: NodeId, position: Point): void {
    if (!readOnly) onCommand({ type: "moveNode", nodeId, position });
  }

  function handleNudge(nodeId: NodeId, dx: number, dy: number): void {
    const node = findNode(circuit, nodeId);
    if (readOnly || !node) return;
    changeView((current) => current);
    onCommand({
      type: "moveNode",
      nodeId,
      position: { x: node.position.x + dx, y: node.position.y + dy },
    });
  }

  function handleWirePress(wireId: string): void {
    setSelection({ kind: "wire", id: wireId });
    setPending(null);
  }

  function handleBackgroundPress(): void {
    setSelection(null);
    cancelPending();
  }

  function removeNode(nodeId: NodeId): void {
    const node = findNode(circuit, nodeId);
    if (readOnly || !node) return;
    if (locked.has(node.id)) {
      showNotice(
        `${nodeLabel(node)} belongs to the mission and stays on the board.`,
      );
      return;
    }
    const focusWasOnBoard =
      svgRef.current?.contains(document.activeElement) ?? false;
    onCommand({ type: "removeNode", nodeId: node.id });
    setSelection(null);
    announce(`Removed ${nodeLabel(node)}.`);
    if (focusWasOnBoard) svgRef.current?.focus({ preventScroll: true });
  }

  function deleteSelection(): void {
    if (readOnly || liveSelection === null) return;
    if (liveSelection.kind === "node") {
      removeNode(liveSelection.id);
      return;
    }
    const wire = circuit.wires.find(
      (candidate) => candidate.id === liveSelection.id,
    );
    if (!wire) return;
    onCommand({ type: "disconnect", wireId: wire.id });
    setSelection(null);
    announce(
      `Removed the wire from ${pinRefLabel(circuit, wire.from)} to ${pinRefLabel(circuit, wire.to)}.`,
    );
  }

  function place(command: AddNodeCommand): void {
    onCommand(command);
    setSelection({ kind: "node", id: command.node.id });
    announce(`Added ${nodeLabel(command.node)}.`);
  }

  function addNand(): void {
    if (!readOnly && palette.nand) place(addNandCommand(circuit));
  }

  function addModule(module: ModuleBinding): void {
    if (!readOnly) place(addModuleCommand(circuit, module));
  }

  function undoLast(): void {
    if (!canUndo) return;
    onUndo();
    announce("Undid the last change.");
  }

  function redoLast(): void {
    if (!canRedo) return;
    onRedo();
    announce("Redid the change.");
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.defaultPrevented || isTextEntry(event.target)) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();

    if (mod && key === "z" && !readOnly) {
      event.preventDefault();
      if (event.shiftKey) redoLast();
      else undoLast();
      return;
    }
    if (mod && key === "y" && !readOnly) {
      event.preventDefault();
      redoLast();
      return;
    }
    if (mod || event.altKey) return;

    if (event.key === "Escape") {
      if (livePending !== null) {
        event.preventDefault();
        cancelPending();
      } else if (liveSelection !== null) {
        event.preventDefault();
        setSelection(null);
      }
      return;
    }
    // Menus and buttons keep their own keys.
    if (event.target instanceof HTMLSelectElement) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      if (readOnly || liveSelection === null) return;
      event.preventDefault();
      deleteSelection();
      return;
    }
    if (key === "n" && !readOnly && palette.nand) {
      event.preventDefault();
      addNand();
      return;
    }
    if (listMode) return;
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoomBy(ZOOM_STEP);
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      zoomBy(1 / ZOOM_STEP);
    } else if (event.key === "0") {
      event.preventDefault();
      fitCircuit();
    }
  }

  const pendingWanted =
    livePending && pinDirectionOf(circuit, livePending) === "out"
      ? "an input"
      : "an output";
  const help = readOnly
    ? "Arrow keys pan the board. Plus and minus zoom, 0 fits the circuit. List view reads the wiring as text."
    : [
        "Tab moves between parts and their pins.",
        "Press Enter on an output pin, then on an input pin, to connect them.",
        "Enter on a part picks its output, or wires a picked pin to it.",
        "Arrow keys move the selected part.",
        "Delete removes the selection, or the wires on a focused pin.",
        "Escape cancels.",
        palette.nand ? "N adds a NAND gate." : null,
        "List view wires the circuit with menus.",
      ]
        .filter(Boolean)
        .join(" ");

  return (
    // Keyboard shortcuts bubble here from the board, the toolbar and the list.
    // biome-ignore lint/a11y/noStaticElementInteractions: the container only listens; each control is focusable on its own.
    <div
      className={cx(
        "relative flex min-h-0 flex-col bg-paper text-ink",
        className,
      )}
      onKeyDown={handleKeyDown}
    >
      <style href="gatequest-circuit-editor" precedence="medium">
        {EDITOR_STYLES}
      </style>
      <EditorToolbar
        readOnly={readOnly}
        palette={palette}
        canUndo={canUndo}
        canRedo={canRedo}
        deleteAction={describeDelete(circuit, liveSelection, locked)}
        listMode={listMode}
        onAddNand={addNand}
        onAddModule={addModule}
        onUndo={undoLast}
        onRedo={redoLast}
        onDelete={deleteSelection}
        onListModeChange={setListMode}
      />
      <div ref={boardRef} className="relative min-h-72 flex-1 overflow-hidden">
        {listMode ? (
          <WiringList
            circuit={circuit}
            evaluation={evaluation}
            readOnly={readOnly}
            lockedNodeIds={locked}
            highlightNodeIds={highlighted}
            onCommand={onCommand}
            onRemoveNode={removeNode}
          />
        ) : (
          <>
            <EditorCanvas
              circuit={circuit}
              evaluation={evaluation}
              view={view}
              readOnly={readOnly}
              selection={liveSelection}
              pending={livePending}
              highlightNodeIds={highlighted}
              label={`Wiring board: ${circuit.name}`}
              helpId={helpId}
              svgRef={svgRef}
              onViewChange={changeView}
              onPinPress={handlePinPress}
              onPinDrop={handlePinDrop}
              onPinClear={handlePinClear}
              onNodePress={handleNodePress}
              onNodeFocus={(nodeId) =>
                setSelection({ kind: "node", id: nodeId })
              }
              onNodeMove={handleNodeMove}
              onNudge={handleNudge}
              onWirePress={handleWirePress}
              onBackgroundPress={handleBackgroundPress}
            />
            <ZoomControls
              onZoomIn={() => zoomBy(ZOOM_STEP)}
              onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
              onFit={fitCircuit}
            />
            {circuit.nodes.length === 0 && (
              <p className="pointer-events-none absolute inset-x-4 top-1/2 -translate-y-1/2 text-center text-meta text-graphite">
                {readOnly
                  ? "This circuit has no parts."
                  : "Add a NAND gate to start."}
              </p>
            )}
            {offView.length > 0 && !livePending && (
              <p className="absolute top-3 right-3 left-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-rule bg-paper px-3 py-1.5 text-meta sm:left-auto">
                <span>{offViewSentence(offView)}</span>
                <button
                  type="button"
                  className="font-medium text-signal-hi-ink underline-offset-2 hover:underline"
                  onClick={fitCircuit}
                >
                  Fit the circuit
                </button>
              </p>
            )}
            {livePending && (
              <div className="absolute top-3 right-3 left-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-signal-hi-ink/40 bg-paper px-3 py-1.5 text-meta sm:right-auto">
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full bg-signal-hi"
                />
                <span>
                  Choose {pendingWanted} pin for{" "}
                  {pinRefLabel(circuit, livePending)}.
                </span>
                <button
                  type="button"
                  className="font-medium text-signal-hi-ink underline-offset-2 hover:underline"
                  onClick={cancelPending}
                >
                  Cancel
                </button>
              </div>
            )}
          </>
        )}
        <ConnectNotice
          notice={notice}
          onDismiss={() => setNotice(null)}
          className={cx(
            "absolute left-3 flex items-end",
            listMode
              ? "right-3 bottom-3"
              : "right-3 bottom-[4.25rem] sm:right-[9.5rem] sm:bottom-3",
          )}
        />
      </div>
      <p id={helpId} className="sr-only">
        {help}
      </p>
      <output aria-live="polite" className="sr-only">
        {status && <span key={status.id}>{status.text}</span>}
      </output>
    </div>
  );
}
