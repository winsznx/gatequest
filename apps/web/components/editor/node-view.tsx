import type {
  Circuit,
  CircuitNode,
  PinName,
  PinRef,
  Point,
  Signal,
} from "@gatequest/logic";
import { nodeLabel, pinKey, pinsOf } from "@gatequest/logic";
import type { ReactElement } from "react";
import { cx } from "@/components/ui/class-names";
import {
  CHIP_LEG,
  displayLabel,
  inflate,
  LEAD,
  type NodeGeometry,
  nodeGeometry,
  type Rect,
  TERMINAL_TIP,
} from "@/lib/editor-geometry";
import {
  findNode,
  pinLabel,
  pinShortName,
  signalText,
  signalWords,
  sourceLabel,
  wireInto,
} from "@/lib/editor-model";

/** How a pin reads while a connection is being made. */
export type PinState = "idle" | "picked" | "target" | "blocked";

/** Pin values by pinKey(), or null when no evaluation is available. */
export type PinValues = Readonly<Record<string, Signal>> | null;

interface NodeViewProps {
  node: CircuitNode;
  origin: Point;
  circuit: Circuit;
  values: PinValues;
  selected: boolean;
  highlighted: boolean;
  lifted: boolean;
  interactive: boolean;
  pinStates: Readonly<Record<PinName, PinState>>;
  helpId: string;
}

const STROKE = 1.5;

type Tone = "hi" | "lo" | "floating" | "none";

function toneOf(values: PinValues, key: string): Tone {
  if (values === null) return "none";
  const value = values[key];
  if (value === 1) return "hi";
  if (value === 0) return "lo";
  return "floating";
}

const PIN_STROKE: Record<Tone, string> = {
  hi: "stroke-signal-hi",
  lo: "stroke-signal-lo",
  floating: "stroke-caution",
  none: "stroke-ink",
};

const PIN_FILL: Record<Tone, string> = {
  hi: "fill-signal-hi",
  lo: "fill-signal-lo",
  floating: "fill-caution",
  none: "fill-ink",
};

const LAMP: Record<Tone, string> = {
  hi: "fill-signal-hi stroke-signal-hi",
  lo: "fill-paper stroke-signal-lo",
  floating: "fill-caution stroke-caution",
  none: "fill-paper stroke-graphite",
};

const DIGIT: Record<Tone, string> = {
  hi: "fill-signal-hi-ink",
  lo: "fill-graphite",
  floating: "fill-caution-ink",
  none: "fill-graphite",
};

function readSignal(values: PinValues, key: string): Signal | undefined {
  return values === null ? undefined : (values[key] ?? null);
}

const ROLE_DESCRIPTION: Record<CircuitNode["kind"], string> = {
  INPUT: "input terminal",
  OUTPUT: "output terminal",
  NAND: "gate",
  MODULE: "module chip",
};

function nodeAccessibleName(
  node: CircuitNode,
  values: PinValues,
  highlighted: boolean,
): string {
  const { inputs, outputs } = pinsOf(node);
  const readings =
    values === null
      ? []
      : node.kind === "OUTPUT"
        ? inputs.map((pin) =>
            signalWords(readSignal(values, pinKey({ node: node.id, pin }))),
          )
        : outputs.map((pin) => {
            const words = signalWords(
              readSignal(values, pinKey({ node: node.id, pin })),
            );
            return node.kind === "MODULE" && outputs.length > 1
              ? `${pinShortName(node, pin)} ${words}`
              : words;
          });
  const id = node.kind === "MODULE" ? ` #${node.module.circuitId}` : "";
  return [
    `${nodeLabel(node)}${id}`,
    ...readings,
    highlighted ? "highlighted" : null,
  ]
    .filter(Boolean)
    .join(", ");
}

function pinAccessibleName(
  circuit: Circuit,
  node: CircuitNode,
  pin: PinName,
  direction: "in" | "out",
  values: PinValues,
): string {
  const ref: PinRef = { node: node.id, pin };
  const reading =
    values === null ? null : signalWords(readSignal(values, pinKey(ref)));
  if (direction === "in") {
    const wire = wireInto(circuit, ref);
    const source = wire ? findNode(circuit, wire.from.node) : undefined;
    const link =
      wire && source
        ? `from ${sourceLabel(source, wire.from.pin)}`
        : "not connected";
    return [pinLabel(node, pin), reading, link].filter(Boolean).join(", ");
  }
  const count = circuit.wires.filter(
    (wire) => wire.from.node === node.id && wire.from.pin === pin,
  ).length;
  const fanOut =
    count === 0 ? "no wires" : count === 1 ? "1 wire" : `${count} wires`;
  return [`${pinLabel(node, pin)}`, reading, fanOut].filter(Boolean).join(", ");
}

/** pinKey of a terminal's one pin: an input terminal's output, an output terminal's input. */
function terminalKey(node: CircuitNode): string {
  const { inputs, outputs } = pinsOf(node);
  const [pin = ""] = node.kind === "INPUT" ? outputs : inputs;
  return pinKey({ node: node.id, pin });
}

/** The drawn part: schematic symbol, terminal flag or DIP chip. */
function PartSymbol({
  node,
  geometry,
  values,
}: {
  node: CircuitNode;
  geometry: NodeGeometry;
  values: PinValues;
}): ReactElement {
  const { width, height } = geometry;
  switch (node.kind) {
    case "NAND":
      return (
        <>
          <path
            d="M0 12H12M0 36H12M68 24H72"
            className="fill-none stroke-ink"
            strokeWidth={STROKE}
          />
          <path
            d="M12 0H36A24 24 0 0 1 36 48H12Z"
            className="fill-paper stroke-ink"
            strokeWidth={STROKE}
            strokeLinejoin="round"
          />
          <circle
            cx={64}
            cy={24}
            r={4}
            className="fill-paper stroke-ink"
            strokeWidth={STROKE}
          />
          <text
            x={36}
            y={64}
            textAnchor="middle"
            className="fill-graphite text-[11px]"
          >
            {nodeLabel(node)}
          </text>
        </>
      );
    case "INPUT": {
      const key = terminalKey(node);
      const tone = toneOf(values, key);
      const tip = width - LEAD;
      return (
        <>
          <path
            d={`M${tip} 24H${width}`}
            className="fill-none stroke-ink"
            strokeWidth={STROKE}
          />
          <path
            d={`M0 8H${tip - TERMINAL_TIP}L${tip} 24L${tip - TERMINAL_TIP} 40H0Z`}
            className="fill-tray stroke-ink"
            strokeWidth={STROKE}
            strokeLinejoin="round"
          />
          <circle
            cx={13}
            cy={24}
            r={4}
            className={LAMP[tone]}
            strokeWidth={STROKE}
          />
          <text
            x={24}
            y={24}
            dy="0.35em"
            className="fill-ink text-[12px] font-medium"
          >
            {displayLabel(node.label)}
          </text>
          {values !== null && (
            <text
              x={tip - TERMINAL_TIP - 3}
              y={24}
              dy="0.35em"
              textAnchor="end"
              className={cx("font-mono text-[12px] font-semibold", DIGIT[tone])}
            >
              {signalText(readSignal(values, key))}
            </text>
          )}
        </>
      );
    }
    case "OUTPUT": {
      const key = terminalKey(node);
      const tone = toneOf(values, key);
      const tip = width;
      return (
        <>
          <path
            d={`M0 24H${LEAD}`}
            className="fill-none stroke-ink"
            strokeWidth={STROKE}
          />
          <path
            d={`M${LEAD} 8H${tip - TERMINAL_TIP}L${tip} 24L${tip - TERMINAL_TIP} 40H${LEAD}Z`}
            className="fill-tray stroke-ink"
            strokeWidth={STROKE}
            strokeLinejoin="round"
          />
          <circle
            cx={LEAD + 13}
            cy={24}
            r={4}
            className={LAMP[tone]}
            strokeWidth={STROKE}
          />
          <text
            x={LEAD + 24}
            y={24}
            dy="0.35em"
            className="fill-ink text-[12px] font-medium"
          >
            {displayLabel(node.label)}
          </text>
          {values !== null && (
            <text
              x={tip - TERMINAL_TIP - 3}
              y={24}
              dy="0.35em"
              textAnchor="end"
              className={cx("font-mono text-[12px] font-semibold", DIGIT[tone])}
            >
              {signalText(readSignal(values, key))}
            </text>
          )}
        </>
      );
    }
    case "MODULE":
      return (
        <ChipSymbol
          node={node}
          geometry={geometry}
          width={width}
          height={height}
        />
      );
  }
}

/**
 * A published module drawn as a DIP chip: a notch, a pin-1 dot, the label and
 * the circuit id printed on top. It shares the --chip-body and --chip-print
 * tokens with the machine's ModuleChip, so both keep one dark body in both
 * themes, outlined in --ink so it still separates from dark paper.
 */
function ChipSymbol({
  node,
  geometry,
  width,
  height,
}: {
  node: Extract<CircuitNode, { kind: "MODULE" }>;
  geometry: NodeGeometry;
  width: number;
  height: number;
}): ReactElement {
  const { inputs, outputs } = pinsOf(node);
  const left = CHIP_LEG;
  const right = width - CHIP_LEG;
  const top = 6;
  const bottom = height - 6;
  const mid = width / 2;
  const r = 3;
  const body = [
    `M${left + r} ${top}H${mid - 6}A6 6 0 0 0 ${mid + 6} ${top}H${right - r}`,
    `Q${right} ${top} ${right} ${top + r}V${bottom - r}Q${right} ${bottom} ${right - r} ${bottom}`,
    `H${left + r}Q${left} ${bottom} ${left} ${bottom - r}V${top + r}Q${left} ${top} ${left + r} ${top}Z`,
  ].join("");
  const legY = (pin: PinName): number => geometry.pins[pin]?.y ?? 0;

  return (
    <>
      <path
        d={[
          ...inputs.map((pin) => `M0 ${legY(pin)}H${left}`),
          ...outputs.map((pin) => `M${right} ${legY(pin)}H${width}`),
        ].join("")}
        className="fill-none stroke-ink"
        strokeWidth={STROKE}
      />
      <path
        d={body}
        className="fill-chip-body stroke-ink"
        strokeWidth={STROKE}
      />
      <circle
        cx={left + 7}
        cy={top + 7}
        r={1.75}
        className="fill-chip-print/45"
      />
      {inputs.map((pin) => (
        <text
          key={pin}
          x={left + 6}
          y={legY(pin)}
          dy="0.35em"
          className="fill-chip-print/70 text-[9px]"
        >
          {pinShortName(node, pin)}
        </text>
      ))}
      {outputs.map((pin) => (
        <text
          key={pin}
          x={right - 6}
          y={legY(pin)}
          dy="0.35em"
          textAnchor="end"
          className="fill-chip-print/70 text-[9px]"
        >
          {pinShortName(node, pin)}
        </text>
      ))}
      <text
        x={mid}
        y={height / 2 - 2}
        textAnchor="middle"
        className="fill-chip-print text-[12px] font-semibold"
      >
        {displayLabel(node.module.label)}
      </text>
      <text
        x={mid}
        y={height / 2 + 11}
        textAnchor="middle"
        className="fill-chip-print/85 font-mono text-[10px]"
      >
        #{node.module.circuitId}
      </text>
    </>
  );
}

const TAG: Record<Tone, { box: string; text: string; dashed: boolean }> = {
  hi: {
    box: "fill-signal-hi-ink stroke-signal-hi-ink",
    text: "fill-on-signal",
    dashed: false,
  },
  lo: {
    box: "fill-paper stroke-signal-lo",
    text: "fill-graphite",
    dashed: false,
  },
  floating: {
    box: "fill-paper stroke-caution",
    text: "fill-caution-ink",
    dashed: true,
  },
  none: { box: "fill-paper stroke-rule", text: "fill-graphite", dashed: false },
};

/** The 1 / 0 / ? tag that sits just above the wire at an input pin. */
function ValueTag({
  at,
  value,
}: {
  at: Point;
  value: Signal | undefined;
}): ReactElement {
  const tone: Tone = value === 1 ? "hi" : value === 0 ? "lo" : "floating";
  const style = TAG[tone];
  return (
    <g
      transform={`translate(${at.x - 19} ${at.y - 17})`}
      className="pointer-events-none"
    >
      <rect
        width={14}
        height={12}
        rx={3}
        className={style.box}
        strokeWidth={1}
        strokeDasharray={style.dashed ? "2 1.5" : undefined}
      />
      <text
        x={7}
        y={6}
        dy="0.35em"
        textAnchor="middle"
        className={cx("font-mono text-[9px] font-semibold", style.text)}
      >
        {signalText(value)}
      </text>
    </g>
  );
}

function PinMarker({
  node,
  pin,
  at,
  direction,
  state,
  interactive,
  circuit,
  values,
}: {
  node: CircuitNode;
  pin: PinName;
  at: Point;
  direction: "in" | "out";
  state: PinState;
  interactive: boolean;
  circuit: Circuit;
  values: PinValues;
}): ReactElement {
  const tone = toneOf(values, pinKey({ node: node.id, pin }));
  const marker =
    direction === "in" ? (
      <rect
        x={-4}
        y={-4}
        width={8}
        height={8}
        className={cx("fill-paper", PIN_STROKE[tone])}
        strokeWidth={STROKE}
      />
    ) : (
      <circle r={4} className={PIN_FILL[tone]} />
    );
  const transform = `translate(${at.x} ${at.y})`;

  if (!interactive) {
    return <g transform={transform}>{marker}</g>;
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: SVG has no <button>; this group is the pin's control.
    <g
      data-pin-node={node.id}
      data-pin-name={pin}
      role="button"
      tabIndex={0}
      aria-label={pinAccessibleName(circuit, node, pin, direction, values)}
      aria-pressed={state === "picked"}
      transform={transform}
      className={cx(
        "group/pin cursor-crosshair outline-none transition-opacity duration-150",
        state === "blocked" && "opacity-30",
      )}
    >
      <circle r={11} className="fill-transparent" />
      {/* Keeps the target at least 24px across on screen when the board is zoomed out. */}
      <circle
        r={0.5}
        className="fill-none stroke-transparent"
        strokeWidth={24}
        vectorEffect="non-scaling-stroke"
      />
      {state === "target" && (
        <circle
          r={8}
          className="fill-signal-hi/15 stroke-signal-hi-ink"
          strokeWidth={STROKE}
        />
      )}
      {state === "picked" && (
        <circle
          r={8.5}
          className="fill-signal-hi/20 stroke-signal-hi-ink"
          strokeWidth={2}
        />
      )}
      <circle
        r={10}
        className="fill-none stroke-signal-hi-ink opacity-0 group-focus-visible/pin:opacity-100"
        strokeWidth={2}
      />
      {marker}
    </g>
  );
}

export function NodeView({
  node,
  origin,
  circuit,
  values,
  selected,
  highlighted,
  lifted,
  interactive,
  pinStates,
  helpId,
}: NodeViewProps): ReactElement {
  const geometry = nodeGeometry(node);
  const { inputs, outputs } = pinsOf(node);
  const body: Rect = {
    x: 0,
    y: 0,
    width: geometry.width,
    height: geometry.height,
  };
  const focusRing = inflate(body, 5);
  const halo = inflate(body, 9);
  const pins = [
    ...inputs.map((pin) => ({ pin, direction: "in" as const })),
    ...outputs.map((pin) => ({ pin, direction: "out" as const })),
  ];
  const name = nodeAccessibleName(node, values, highlighted);
  const drawing = (
    <>
      {highlighted && (
        <rect
          {...halo}
          rx={10}
          className="fill-caution/10 stroke-caution"
          strokeWidth={STROKE}
          strokeDasharray="5 4"
        />
      )}
      <rect
        {...focusRing}
        rx={7}
        className={cx(
          "fill-none stroke-signal-hi-ink",
          selected
            ? "opacity-100"
            : "opacity-0 group-focus-visible/node:opacity-100",
        )}
        strokeWidth={2}
      />
      <rect {...body} className="fill-transparent" />
      <PartSymbol node={node} geometry={geometry} values={values} />
    </>
  );

  return (
    <g
      transform={`translate(${origin.x} ${origin.y})`}
      className={lifted ? "gq-lifted" : undefined}
    >
      {interactive ? (
        // biome-ignore lint/a11y/useSemanticElements: SVG has no <button>; this group is the part's control.
        <g
          data-node-id={node.id}
          role="button"
          tabIndex={0}
          aria-label={name}
          aria-roledescription={ROLE_DESCRIPTION[node.kind]}
          aria-pressed={selected}
          aria-describedby={helpId}
          className={cx(
            "group/node outline-none",
            lifted ? "cursor-grabbing" : "cursor-grab",
          )}
        >
          {drawing}
        </g>
      ) : (
        <g>
          <title>{name}</title>
          {drawing}
        </g>
      )}
      {pins.map(({ pin, direction }) => {
        const at = geometry.pins[pin];
        if (!at) return null;
        return (
          <PinMarker
            key={pin}
            node={node}
            pin={pin}
            at={at}
            direction={direction}
            state={pinStates[pin] ?? "idle"}
            interactive={interactive}
            circuit={circuit}
            values={values}
          />
        );
      })}
      {values !== null &&
        inputs.map((pin) => {
          const at = geometry.pins[pin];
          return at ? (
            <ValueTag
              key={pin}
              at={at}
              value={readSignal(values, pinKey({ node: node.id, pin }))}
            />
          ) : null;
        })}
    </g>
  );
}
