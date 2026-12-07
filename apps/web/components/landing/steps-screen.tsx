"use client";

import { getModule, MISSIONS } from "@gatequest/content";
import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { curatedBenchModule } from "@/components/home/bench-modules";
import { ModuleChip } from "@/components/machine/module-chip";
import { cx } from "@/components/ui/class-names";
import { IconPass } from "@/components/ui/icons";
import { ValuePill } from "@/components/ui/value-pill";
import { HEADLINE, Screen } from "./screen";

const GATE = MISSIONS.find((mission) => mission.id === "loading-gate");
const AND_CHIP = curatedBenchModule(getModule("and-gatesmith-1")).chip;

/** The loading gate's expected rows, LSB-first: row i packs Sensor A in bit 0. */
const ROWS = (GATE?.expected ?? []).map((outputs, index) => ({
  a: (index & 1) as 0 | 1,
  b: ((index >> 1) & 1) as 0 | 1,
  out: outputs[0] ?? null,
}));

/** A NAND symbol in the editor's geometry, placed at (x, y). */
function Nand({ x, y }: { x: number; y: number }): ReactElement {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path
        d="M0 12H12M0 36H12M68 24H72"
        className="fill-none stroke-ink"
        strokeWidth={1.5}
      />
      <path
        d="M12 0H36A24 24 0 0 1 36 48H12Z"
        className="fill-paper stroke-ink"
        strokeWidth={1.5}
        strokeLinejoin="round"
      />
      <circle
        cx={64}
        cy={24}
        r={4}
        className="fill-paper stroke-ink"
        strokeWidth={1.5}
      />
    </g>
  );
}

/** Two NANDs wired into an AND, as the workshop's board draws them. */
function BoardFragment(): ReactElement {
  return (
    <svg
      viewBox="0 0 300 120"
      className="h-full w-full"
      role="img"
      aria-label="A wiring board: sensors A and B feed one NAND gate, whose output feeds both inputs of a second NAND gate"
    >
      <defs>
        <pattern
          id="steps-grid"
          width="12"
          height="12"
          patternUnits="userSpaceOnUse"
        >
          <circle cx="1" cy="1" r="1" className="fill-rule" />
        </pattern>
      </defs>
      <rect width="300" height="120" fill="url(#steps-grid)" />
      <g className="fill-none" strokeWidth={2}>
        <path d="M34 38H62M34 82H50V62H62" className="stroke-signal-hi" />
        <path
          d="M134 50H146V38H170M146 50V62H170"
          className="stroke-signal-lo"
        />
        <path d="M242 50H268" className="stroke-signal-hi" />
      </g>
      <g className="text-[11px]">
        <rect
          x="6"
          y="28"
          width="28"
          height="20"
          rx="3"
          className="fill-tray stroke-ink"
          strokeWidth={1.5}
        />
        <text
          x="20"
          y="42"
          textAnchor="middle"
          className="fill-ink font-medium"
        >
          A
        </text>
        <rect
          x="6"
          y="72"
          width="28"
          height="20"
          rx="3"
          className="fill-tray stroke-ink"
          strokeWidth={1.5}
        />
        <text
          x="20"
          y="86"
          textAnchor="middle"
          className="fill-ink font-medium"
        >
          B
        </text>
      </g>
      <Nand x={62} y={26} />
      <Nand x={170} y={26} />
      <circle
        cx="274"
        cy="50"
        r="7"
        className="fill-signal-hi stroke-ink"
        strokeWidth={1.5}
      />
    </svg>
  );
}

function TableFragment(): ReactElement {
  return (
    <div className="flex h-full flex-col justify-center gap-1.5 px-3 py-2">
      <table className="w-full text-meta">
        <caption className="sr-only">
          The loading gate's four cases, all passing
        </caption>
        <thead>
          <tr className="text-graphite">
            <th scope="col" className="pb-1 text-left font-normal">
              A
            </th>
            <th scope="col" className="pb-1 text-left font-normal">
              B
            </th>
            <th scope="col" className="pb-1 text-left font-normal">
              Gate
            </th>
            <th scope="col" className="pb-1 text-right font-normal">
              <span className="sr-only">Result</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {ROWS.map((row) => (
            <tr key={`${row.a}${row.b}`} className="border-t border-rule">
              <td className="py-[clamp(0.1rem,0.5svh,0.3rem)]">
                <ValuePill value={row.a} size="sm" />
              </td>
              <td>
                <ValuePill value={row.b} size="sm" />
              </td>
              <td>
                <ValuePill value={row.out} size="sm" />
              </td>
              <td className="text-right">
                <IconPass
                  className="ml-auto text-pass-ink"
                  aria-label="passes"
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="flex items-center gap-1.5 text-meta font-medium text-pass-ink">
        All 4 cases pass
      </p>
    </div>
  );
}

function ChipFragment({ lit }: { lit: boolean }): ReactElement {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 py-2">
      <div
        className={cx(
          "transition-transform duration-500 ease-out motion-reduce:transition-none",
          lit ? "translate-y-0" : "-translate-y-3",
        )}
      >
        <ModuleChip chip={AND_CHIP} size="sm" className="md:hidden" />
        <ModuleChip chip={AND_CHIP} size="md" className="max-md:hidden" />
      </div>
      <div
        className="h-2 w-[70%] rounded-chip border border-ink bg-steel"
        aria-hidden="true"
      />
      <p className="text-meta text-graphite">Logic bay</p>
    </div>
  );
}

interface Step {
  title: string;
  line: string;
  fragment: (lit: boolean) => ReactNode;
}

const STEPS: readonly Step[] = [
  {
    title: "Wire it",
    line: "Build the rule from NAND gates on a board, by mouse, touch or keyboard.",
    fragment: () => <BoardFragment />,
  },
  {
    title: "Test it",
    line: "Every combination of inputs is checked, so a gate that works once still has to work always.",
    fragment: () => <TableFragment />,
  },
  {
    title: "Reuse it",
    line: "Drop in a circuit someone else published, and your machine runs on it.",
    fragment: (lit) => <ChipFragment lit={lit} />,
  },
];

/**
 * Screen 3. Three columns joined by one signal wire that lights from left to right the first
 * time the screen comes into view; on a phone, three compact rows on a vertical wire.
 */
export function StepsScreen(): ReactElement {
  const list = useRef<HTMLOListElement>(null);
  const [lit, setLit] = useState(false);

  useEffect(() => {
    const node = list.current;
    if (node === null) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setLit(true);
        observer.disconnect();
      },
      { threshold: 0.4 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <Screen labelledBy="steps-heading">
      <h2 id="steps-heading" className={HEADLINE}>
        Wire it. Test it. Reuse it.
      </h2>
      <ol
        ref={list}
        className="relative mt-[clamp(1rem,4svh,3rem)] grid gap-[clamp(0.6rem,1.8svh,1rem)] md:grid-cols-3 md:gap-[clamp(1rem,2.5vw,2.5rem)]"
      >
        <span
          aria-hidden="true"
          className="absolute top-0 bottom-0 left-3 w-0.5 bg-rule md:top-3 md:right-0 md:bottom-auto md:left-0 md:h-0.5 md:w-auto"
        >
          <span
            className={cx(
              "absolute inset-0 origin-top bg-signal-hi transition-transform duration-[1400ms] ease-in-out motion-reduce:transition-none md:origin-left",
              lit ? "scale-100" : "max-md:scale-y-0 md:scale-x-0",
            )}
          />
        </span>
        {STEPS.map((step, index) => (
          <li
            key={step.title}
            className="relative grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,9.5rem)] items-center gap-x-3 md:flex md:flex-col md:items-stretch md:gap-0"
          >
            <span
              className={cx(
                "z-10 flex size-6 items-center justify-center rounded-full border text-meta font-semibold transition-colors duration-300 motion-reduce:transition-none",
                lit
                  ? "border-signal-hi-ink bg-signal-hi-ink text-on-signal"
                  : "border-rule bg-bench text-graphite",
              )}
              style={{ transitionDelay: lit ? `${index * 450}ms` : "0ms" }}
            >
              {index + 1}
            </span>
            <div className="md:mt-[clamp(0.75rem,2.5svh,1.5rem)]">
              <h3 className="text-[clamp(1.0625rem,0.95rem+0.6vw,1.5rem)] font-semibold tracking-[-0.01em]">
                {step.title}
              </h3>
              <p className="mt-1 text-meta text-graphite md:text-body md:max-w-[26em]">
                {step.line}
              </p>
            </div>
            <div className="h-[clamp(5.5rem,15svh,8rem)] overflow-hidden rounded-panel border border-rule bg-paper md:mt-[clamp(0.75rem,2.5svh,1.5rem)] md:h-[clamp(11rem,34svh,18rem)]">
              {step.fragment(lit)}
            </div>
          </li>
        ))}
      </ol>
    </Screen>
  );
}
