import type {
  Circuit,
  CircuitNode,
  Evaluation,
  NodeId,
  PinName,
  PinRef,
  Point,
  Signal,
} from "@gatequest/logic";
import { pinDirection, pinKey, pinsOf } from "@gatequest/logic";
import {
  type ReactElement,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { cx } from "@/components/ui/class-names";
import {
  GRID,
  panViewBox,
  pinPosition,
  type Rect,
  snapPoint,
  zoomViewBox,
} from "@/lib/editor-geometry";
import {
  connectPins,
  displayOrder,
  findNode,
  pinDirectionOf,
  samePin,
} from "@/lib/editor-model";
import {
  circuitWireRequests,
  routeWire,
  routeWires,
  toPathData,
} from "@/lib/wire-path";
import { NodeView, type PinState, type PinValues } from "./node-view";

export type EditorSelection =
  | { kind: "node"; id: NodeId }
  | { kind: "wire"; id: string }
  | null;

export type ViewUpdate = (view: Rect) => Rect;

interface EditorCanvasProps {
  circuit: Circuit;
  evaluation: Evaluation | null;
  view: Rect;
  readOnly: boolean;
  selection: EditorSelection;
  pending: PinRef | null;
  highlightNodeIds: ReadonlySet<NodeId>;
  label: string;
  helpId: string;
  svgRef: RefObject<SVGSVGElement | null>;
  onViewChange: (update: ViewUpdate) => void;
  onPinPress: (pin: PinRef) => void;
  onPinDrop: (from: PinRef, to: PinRef) => void;
  onPinClear: (pin: PinRef) => void;
  onNodePress: (nodeId: NodeId, via: "pointer" | "keyboard") => void;
  onNodeFocus: (nodeId: NodeId) => void;
  onNodeMove: (nodeId: NodeId, position: Point) => void;
  onNudge: (nodeId: NodeId, dx: number, dy: number) => void;
  onWirePress: (wireId: string) => void;
  onBackgroundPress: () => void;
}

type Gesture =
  | {
      kind: "node";
      pointerId: number;
      nodeId: NodeId;
      startClient: Point;
      startWorld: Point;
      origin: Point;
      moved: boolean;
    }
  | {
      kind: "pin";
      pointerId: number;
      pin: PinRef;
      startClient: Point;
      moved: boolean;
    }
  | {
      kind: "wire";
      pointerId: number;
      wireId: string;
      startClient: Point;
      moved: boolean;
    }
  | {
      kind: "pan";
      pointerId: number;
      startClient: Point;
      startView: Rect;
      scale: number;
      moved: boolean;
    }
  | {
      kind: "pinch";
      startView: Rect;
      startDistance: number;
      startMid: Point;
      anchor: Point;
      scale: number;
    };

/** Client pixels a press may wander before it counts as a drag rather than a tap. */
const DRAG_THRESHOLD = 4;
const FAST_NUDGE = 4;
const KEY_PAN = 0.1;
const WHEEL_ZOOM_RATE = 0.0035;
const WHEEL_ZOOM_STEP_LIMIT = 60;
const LINE_HEIGHT = 16;

const ARROWS: Readonly<Record<string, Point>> = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
};

type WireTone = "hi" | "lo" | "floating" | "none";

const WIRE_STROKE: Record<WireTone, string> = {
  hi: "stroke-signal-hi",
  lo: "stroke-signal-lo",
  floating: "stroke-caution",
  none: "stroke-graphite",
};

const JUNCTION_FILL: Record<WireTone, string> = {
  hi: "fill-signal-hi",
  lo: "fill-signal-lo",
  floating: "fill-caution",
  none: "fill-graphite",
};

function wireTone(value: Signal | undefined): WireTone {
  if (value === undefined) return "none";
  if (value === 1) return "hi";
  if (value === 0) return "lo";
  return "floating";
}

function clientPoint(event: { clientX: number; clientY: number }): Point {
  return { x: event.clientX, y: event.clientY };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function toWorld(svg: SVGSVGElement, client: Point): Point | null {
  const matrix = svg.getScreenCTM();
  if (!matrix) return null;
  const point = new DOMPoint(client.x, client.y).matrixTransform(
    matrix.inverse(),
  );
  return { x: point.x, y: point.y };
}

/** Client pixels per world unit at the current zoom. */
function screenScale(svg: SVGSVGElement): number {
  return svg.getScreenCTM()?.a ?? 1;
}

function pinElement(target: Element | null): SVGElement | null {
  return target?.closest<SVGElement>("[data-pin-node]") ?? null;
}

function pinOf(element: SVGElement | null): PinRef | null {
  const node = element?.dataset.pinNode;
  const pin = element?.dataset.pinName;
  return node !== undefined && pin !== undefined ? { node, pin } : null;
}

function nodeElement(target: Element | null): SVGElement | null {
  return target?.closest<SVGElement>("[data-node-id]") ?? null;
}

function wireIdOf(target: Element | null): string | null {
  return target?.closest<SVGElement>("[data-wire-id]")?.dataset.wireId ?? null;
}

function asElement(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : null;
}

function WireView({
  id,
  points,
  value,
  selected,
  interactive,
}: {
  id: string;
  points: Point[];
  value: Signal | undefined;
  selected: boolean;
  interactive: boolean;
}): ReactElement {
  const d = toPathData(points);
  const tone = wireTone(value);
  // A pulse runs along the wire only when its value changes, never on first draw.
  const [shownValue, setShownValue] = useState(value);
  const [pulses, setPulses] = useState(0);
  if (shownValue !== value) {
    setShownValue(value);
    setPulses(pulses + 1);
  }

  return (
    <g
      data-wire-id={interactive ? id : undefined}
      className={interactive ? "cursor-pointer" : undefined}
    >
      <path d={d} className="fill-none stroke-transparent" strokeWidth={12} />
      <path
        d={d}
        className="fill-none stroke-transparent"
        strokeWidth={14}
        vectorEffect="non-scaling-stroke"
      />
      {selected && (
        <path
          d={d}
          className="fill-none stroke-signal-hi-ink opacity-30"
          strokeWidth={10}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      <path
        d={d}
        className={cx(
          "fill-none transition-[stroke] duration-200",
          WIRE_STROKE[tone],
        )}
        strokeWidth={2}
        strokeLinejoin="round"
        strokeDasharray={tone === "floating" ? "5 4" : undefined}
      />
      {pulses > 0 && (tone === "hi" || tone === "lo") && (
        <path
          key={pulses}
          d={d}
          pathLength={1}
          className={cx(
            "gq-wire-pulse pointer-events-none fill-none",
            WIRE_STROKE[tone],
          )}
          strokeWidth={4}
          strokeLinecap="round"
        />
      )}
    </g>
  );
}

function pinStatesFor(
  circuit: Circuit,
  node: CircuitNode,
  pending: PinRef | null,
): Record<PinName, PinState> {
  const states: Record<PinName, PinState> = {};
  if (pending === null) return states;
  const pendingDirection = pinDirectionOf(circuit, pending);
  const { inputs, outputs } = pinsOf(node);
  for (const pin of [...inputs, ...outputs]) {
    const ref = { node: node.id, pin };
    if (samePin(ref, pending)) states[pin] = "picked";
    else if (pinDirection(node, pin) === pendingDirection)
      states[pin] = "blocked";
    else
      states[pin] = connectPins(circuit, pending, ref).ok
        ? "target"
        : "blocked";
  }
  return states;
}

/**
 * The SVG wiring board. It owns only transient gesture state (a part being
 * dragged, a wire being drawn, the pointer for the preview line); every lasting
 * change leaves through the callbacks.
 */
export function EditorCanvas({
  circuit,
  evaluation,
  view,
  readOnly,
  selection,
  pending,
  highlightNodeIds,
  label,
  helpId,
  svgRef,
  onViewChange,
  onPinPress,
  onPinDrop,
  onPinClear,
  onNodePress,
  onNodeFocus,
  onNodeMove,
  onNudge,
  onWirePress,
  onBackgroundPress,
}: EditorCanvasProps): ReactElement {
  const gridId = `${useId().replace(/[^\w-]/g, "")}-grid`;
  const gestureRef = useRef<Gesture | null>(null);
  const pointersRef = useRef<Map<number, Point> | null>(null);
  const [drag, setDrag] = useState<{ nodeId: NodeId; position: Point } | null>(
    null,
  );
  const [wireDrag, setWireDrag] = useState<{ from: PinRef; to: Point } | null>(
    null,
  );
  const [hover, setHover] = useState<{ pending: string; point: Point } | null>(
    null,
  );

  const values: PinValues = evaluation?.pins ?? null;
  const positionOf = (node: CircuitNode): Point =>
    drag?.nodeId === node.id ? drag.position : node.position;

  const routed = routeWires(circuitWireRequests(circuit, positionOf));

  const previewFrom = wireDrag?.from ?? pending;
  const previewTo =
    wireDrag?.to ??
    (pending !== null && hover?.pending === pinKey(pending)
      ? hover.point
      : null);
  const previewNode = previewFrom
    ? findNode(circuit, previewFrom.node)
    : undefined;
  const previewAnchor =
    previewFrom && previewNode
      ? pinPosition(previewNode, previewFrom.pin, positionOf(previewNode))
      : undefined;
  const preview =
    previewFrom && previewAnchor && previewTo
      ? pinDirectionOf(circuit, previewFrom) === "out"
        ? routeWire(previewAnchor, snapPoint(previewTo))
        : routeWire(snapPoint(previewTo), previewAnchor)
      : null;

  function activePointers(): Map<number, Point> {
    pointersRef.current ??= new Map();
    return pointersRef.current;
  }

  function cancelGesture(): void {
    gestureRef.current = null;
    setDrag(null);
    setWireDrag(null);
  }

  const handleWheel = useEffectEvent((event: WheelEvent) => {
    const svg = svgRef.current;
    if (!svg) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      const anchor = toWorld(svg, clientPoint(event));
      if (!anchor) return;
      const step = Math.max(
        -WHEEL_ZOOM_STEP_LIMIT,
        Math.min(WHEEL_ZOOM_STEP_LIMIT, event.deltaY),
      );
      const factor = Math.exp(-step * WHEEL_ZOOM_RATE);
      onViewChange((current) => zoomViewBox(current, factor, anchor));
      return;
    }
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? LINE_HEIGHT
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? svg.clientHeight
          : 1;
    const sideways = event.shiftKey && event.deltaX === 0;
    const dx = (sideways ? event.deltaY : event.deltaX) * unit;
    const dy = (sideways ? 0 : event.deltaY) * unit;
    const scale = screenScale(svg);
    onViewChange((current) => panViewBox(current, dx / scale, dy / scale));
  });

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    // React registers wheel listeners as passive, so the board's own handler
    // is attached here to be allowed to stop the page from scrolling.
    const listener = (event: WheelEvent): void => handleWheel(event);
    svg.addEventListener("wheel", listener, { passive: false });
    return () => svg.removeEventListener("wheel", listener);
  }, [svgRef]);

  function startPinch(svg: SVGSVGElement): void {
    const [a, b] = [...activePointers().values()];
    if (!a || !b) return;
    cancelGesture();
    const startMid = midpoint(a, b);
    const anchor = toWorld(svg, startMid);
    if (!anchor) return;
    gestureRef.current = {
      kind: "pinch",
      startView: view,
      startDistance: Math.max(1, distance(a, b)),
      startMid,
      anchor,
      scale: screenScale(svg),
    };
  }

  function handlePointerDown(event: ReactPointerEvent<SVGSVGElement>): void {
    if (event.button !== 0 && event.button !== 1) return;
    const svg = event.currentTarget;
    const client = clientPoint(event);
    const pointers = activePointers();
    pointers.set(event.pointerId, client);
    // Stops text selection and the compatibility mousedown, whose default focus
    // handling would fight the explicit focus() calls below.
    event.preventDefault();
    svg.setPointerCapture(event.pointerId);

    if (pointers.size === 2) {
      startPinch(svg);
      return;
    }
    if (pointers.size > 2) return;

    const target = asElement(event.target);
    const editable = event.button === 0 && !readOnly;
    const pinTarget = editable ? pinElement(target) : null;
    const pin = pinOf(pinTarget);
    if (pinTarget && pin) {
      pinTarget.focus({ preventScroll: true });
      gestureRef.current = {
        kind: "pin",
        pointerId: event.pointerId,
        pin,
        startClient: client,
        moved: false,
      };
      return;
    }

    const partTarget = editable ? nodeElement(target) : null;
    const node = partTarget?.dataset.nodeId
      ? findNode(circuit, partTarget.dataset.nodeId)
      : undefined;
    const startWorld = toWorld(svg, client);
    if (partTarget && node && startWorld) {
      partTarget.focus({ preventScroll: true });
      gestureRef.current = {
        kind: "node",
        pointerId: event.pointerId,
        nodeId: node.id,
        startClient: client,
        startWorld,
        origin: node.position,
        moved: false,
      };
      return;
    }

    const wireId = editable ? wireIdOf(target) : null;
    if (wireId) {
      svg.focus({ preventScroll: true });
      gestureRef.current = {
        kind: "wire",
        pointerId: event.pointerId,
        wireId,
        startClient: client,
        moved: false,
      };
      return;
    }

    svg.focus({ preventScroll: true });
    gestureRef.current = {
      kind: "pan",
      pointerId: event.pointerId,
      startClient: client,
      startView: view,
      scale: screenScale(svg),
      moved: false,
    };
  }

  function handlePointerMove(event: ReactPointerEvent<SVGSVGElement>): void {
    const svg = event.currentTarget;
    const client = clientPoint(event);
    const pointers = activePointers();
    if (pointers.has(event.pointerId)) pointers.set(event.pointerId, client);
    const gesture = gestureRef.current;

    if (!gesture) {
      if (pending !== null && event.pointerType !== "touch") {
        const point = toWorld(svg, client);
        if (point) setHover({ pending: pinKey(pending), point });
      }
      return;
    }

    if (gesture.kind === "pinch") {
      const [a, b] = [...pointers.values()];
      if (!a || !b) return;
      const zoomed = zoomViewBox(
        gesture.startView,
        distance(a, b) / gesture.startDistance,
        gesture.anchor,
      );
      const applied = gesture.startView.width / zoomed.width;
      const mid = midpoint(a, b);
      const perUnit = gesture.scale * applied;
      onViewChange(() =>
        panViewBox(
          zoomed,
          -(mid.x - gesture.startMid.x) / perUnit,
          -(mid.y - gesture.startMid.y) / perUnit,
        ),
      );
      return;
    }

    if (event.pointerId !== gesture.pointerId) return;
    if (!gesture.moved) {
      if (distance(client, gesture.startClient) < DRAG_THRESHOLD) return;
      gesture.moved = true;
      // Pin the view while a part moves so an auto-fit cannot shift the board under the pointer.
      if (gesture.kind === "node") onViewChange((current) => current);
    }

    switch (gesture.kind) {
      case "node": {
        const world = toWorld(svg, client);
        if (!world) return;
        setDrag({
          nodeId: gesture.nodeId,
          position: snapPoint({
            x: gesture.origin.x + world.x - gesture.startWorld.x,
            y: gesture.origin.y + world.y - gesture.startWorld.y,
          }),
        });
        return;
      }
      case "pin": {
        const world = toWorld(svg, client);
        if (world) setWireDrag({ from: gesture.pin, to: world });
        return;
      }
      case "pan":
        onViewChange(() =>
          panViewBox(
            gesture.startView,
            -(client.x - gesture.startClient.x) / gesture.scale,
            -(client.y - gesture.startClient.y) / gesture.scale,
          ),
        );
        return;
      case "wire":
        return;
    }
  }

  function handlePointerUp(event: ReactPointerEvent<SVGSVGElement>): void {
    const svg = event.currentTarget;
    const pointers = activePointers();
    pointers.delete(event.pointerId);
    const gesture = gestureRef.current;
    if (!gesture) return;
    if (gesture.kind === "pinch") {
      if (pointers.size === 0) gestureRef.current = null;
      return;
    }
    if (event.pointerId !== gesture.pointerId) return;
    gestureRef.current = null;

    switch (gesture.kind) {
      case "node": {
        setDrag(null);
        if (!gesture.moved) {
          onNodePress(gesture.nodeId, "pointer");
          return;
        }
        const world = toWorld(svg, clientPoint(event));
        if (!world) return;
        const position = snapPoint({
          x: gesture.origin.x + world.x - gesture.startWorld.x,
          y: gesture.origin.y + world.y - gesture.startWorld.y,
        });
        if (
          position.x !== gesture.origin.x ||
          position.y !== gesture.origin.y
        ) {
          onNodeMove(gesture.nodeId, position);
        }
        return;
      }
      case "pin": {
        setWireDrag(null);
        if (!gesture.moved) {
          onPinPress(gesture.pin);
          return;
        }
        const target = pinOf(
          pinElement(document.elementFromPoint(event.clientX, event.clientY)),
        );
        if (target && !samePin(target, gesture.pin))
          onPinDrop(gesture.pin, target);
        return;
      }
      case "wire":
        if (!gesture.moved) onWirePress(gesture.wireId);
        return;
      case "pan":
        if (!gesture.moved) onBackgroundPress();
        return;
    }
  }

  function handlePointerCancel(event: ReactPointerEvent<SVGSVGElement>): void {
    activePointers().delete(event.pointerId);
    const gesture = gestureRef.current;
    if (
      gesture &&
      (gesture.kind === "pinch" || gesture.pointerId === event.pointerId)
    ) {
      cancelGesture();
    }
  }

  function handleLostCapture(event: ReactPointerEvent<SVGSVGElement>): void {
    const gesture = gestureRef.current;
    if (
      gesture &&
      gesture.kind !== "pinch" &&
      gesture.pointerId === event.pointerId
    ) {
      activePointers().delete(event.pointerId);
      cancelGesture();
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<SVGSVGElement>): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = asElement(event.target);
    const activate = event.key === "Enter" || event.key === " ";
    const arrow = ARROWS[event.key];

    const pin = pinOf(pinElement(target));
    if (pin) {
      if (activate) {
        event.preventDefault();
        onPinPress(pin);
      } else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        onPinClear(pin);
      }
      return;
    }

    const nodeId = nodeElement(target)?.dataset.nodeId;
    if (nodeId) {
      if (activate) {
        event.preventDefault();
        onNodePress(nodeId, "keyboard");
      } else if (arrow) {
        event.preventDefault();
        const steps = event.shiftKey ? FAST_NUDGE : 1;
        onNudge(nodeId, arrow.x * GRID * steps, arrow.y * GRID * steps);
      }
      return;
    }

    if (arrow && target === event.currentTarget) {
      event.preventDefault();
      onViewChange((current) =>
        panViewBox(
          current,
          arrow.x * current.width * KEY_PAN,
          arrow.y * current.height * KEY_PAN,
        ),
      );
    }
  }

  function handleFocus(event: ReactFocusEvent<SVGSVGElement>): void {
    const target = asElement(event.target);
    const part = nodeElement(target);
    if (part && part === target && part.dataset.nodeId)
      onNodeFocus(part.dataset.nodeId);
  }

  return (
    <svg
      ref={svgRef}
      viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
      preserveAspectRatio="xMidYMid meet"
      role="application"
      aria-roledescription="wiring board"
      aria-label={label}
      aria-describedby={helpId}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the board is an application region; it takes focus so its pan, zoom and undo keys reach it.
      tabIndex={0}
      className={cx(
        "absolute inset-0 size-full touch-none select-none focus-visible:-outline-offset-2",
        readOnly ? "cursor-default" : "cursor-grab active:cursor-grabbing",
      )}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handleLostCapture}
      onPointerLeave={() => setHover(null)}
      onKeyDown={handleKeyDown}
      onFocus={handleFocus}
    >
      <title>{label}</title>
      <defs>
        <pattern
          id={gridId}
          width={GRID}
          height={GRID}
          x={-GRID / 2}
          y={-GRID / 2}
          patternUnits="userSpaceOnUse"
        >
          <circle cx={GRID / 2} cy={GRID / 2} r={1} className="fill-rule" />
        </pattern>
      </defs>
      <rect
        x={-50_000}
        y={-50_000}
        width={100_000}
        height={100_000}
        fill={`url(#${gridId})`}
      />

      <g>
        {circuit.wires.map((wire) => {
          const points = routed.paths[wire.id];
          if (!points) return null;
          return (
            <WireView
              key={wire.id}
              id={wire.id}
              points={points}
              value={
                values === null
                  ? undefined
                  : (values[pinKey(wire.from)] ?? null)
              }
              selected={selection?.kind === "wire" && selection.id === wire.id}
              interactive={!readOnly}
            />
          );
        })}
        {routed.junctions.map(({ net, point }) => (
          <circle
            key={`${net}@${point.x},${point.y}`}
            cx={point.x}
            cy={point.y}
            r={3}
            className={cx(
              "pointer-events-none",
              JUNCTION_FILL[
                wireTone(values === null ? undefined : (values[net] ?? null))
              ],
            )}
          />
        ))}
      </g>

      {displayOrder(circuit).map((node) => (
        <NodeView
          key={node.id}
          node={node}
          origin={positionOf(node)}
          circuit={circuit}
          values={values}
          selected={selection?.kind === "node" && selection.id === node.id}
          highlighted={highlightNodeIds.has(node.id)}
          lifted={drag?.nodeId === node.id}
          interactive={!readOnly}
          pinStates={pinStatesFor(circuit, node, readOnly ? null : pending)}
          helpId={helpId}
        />
      ))}

      {preview && (
        <path
          d={toPathData(preview)}
          className="pointer-events-none fill-none stroke-signal-hi-ink"
          strokeWidth={1.5}
          strokeDasharray="4 4"
        />
      )}
    </svg>
  );
}
