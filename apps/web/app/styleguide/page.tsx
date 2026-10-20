import type { Metadata } from "next";
import type { ReactElement, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { HexValue } from "@/components/ui/hex-value";
import { IconButton } from "@/components/ui/icon-button";
import * as Icons from "@/components/ui/icons";
import { Kbd, Shortcut } from "@/components/ui/kbd";
import { Notice } from "@/components/ui/notice";
import { Panel } from "@/components/ui/panel";
import {
  SourceLabel,
  type SourceLabelKind,
} from "@/components/ui/source-label";
import { Switch } from "@/components/ui/switch";
import { Tabs } from "@/components/ui/tabs";
import { Tooltip } from "@/components/ui/tooltip";
import { ValuePill } from "@/components/ui/value-pill";
import {
  DismissibleNoticeDemo,
  LoadingButtonDemo,
  RailSwitchDemo,
  SwitchDemo,
} from "./demos";
import { StyleguideNav } from "./styleguide-nav";
import { DemoRow, ThemePair } from "./theme-pair";
import { TokenTable } from "./token-table";

export const metadata: Metadata = {
  title: "Style guide",
  robots: { index: false, follow: false },
};

const SECTIONS = [
  { id: "tokens", title: "Color tokens" },
  { id: "type", title: "Type" },
  { id: "shape", title: "Shape and depth" },
  { id: "buttons", title: "Buttons" },
  { id: "icon-buttons", title: "Icon buttons" },
  { id: "switches", title: "Switches" },
  { id: "tabs", title: "Tabs" },
  { id: "tooltips", title: "Tooltips" },
  { id: "source-labels", title: "Source labels" },
  { id: "values", title: "Values" },
  { id: "panels", title: "Panels" },
  { id: "notices", title: "Notices" },
  { id: "keys", title: "Keys" },
  { id: "icons", title: "Icons" },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

/** Made-up values. Nothing on this page was read from X Layer. */
const EXAMPLE_ADDRESS = "0x1234567890AbcdEF1234567890aBcdEF12345678";
const EXAMPLE_CALLDATA = `0x7b5c4a2e${"00".repeat(31)}01${"00".repeat(31)}40${"00".repeat(31)}0103${"00".repeat(31)}`;

const LOCAL_SOURCES: readonly SourceLabelKind[] = [
  "LOCAL_DRAFT",
  "LOCAL_REF_PREVIEW",
];
const CHAIN_SOURCES: readonly SourceLabelKind[] = [
  "CHAIN_REFERENCE",
  "CHAIN_USER_PUBLISHED",
  "CHAIN_PARENT_REF_VERIFIED",
];
const READ_STATES: readonly SourceLabelKind[] = ["pending", "unavailable"];

type IconComponent = (props: Icons.IconProps) => ReactElement;

const ICON_ENTRIES = Object.entries(Icons).filter(
  (entry): entry is [string, IconComponent] => typeof entry[1] === "function",
);

function Section({
  id,
  description,
  children,
}: {
  id: SectionId;
  description?: ReactNode;
  children: ReactNode;
}): ReactElement {
  const title = SECTIONS.find((section) => section.id === id)?.title ?? id;
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="scroll-mt-6 border-t border-rule pt-10"
    >
      <h2 id={`${id}-title`} className="text-h2">
        {title}
      </h2>
      {description ? (
        <p className="mt-2 max-w-measure text-graphite">{description}</p>
      ) : null}
      <div className="mt-6">{children}</div>
    </section>
  );
}

function SpecimenRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="grid gap-1 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-baseline sm:gap-4">
      <div className="text-meta text-graphite">{label}</div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export default function StyleguidePage(): ReactElement {
  return (
    <>
      <StyleguideNav current="/styleguide" />
      <StyleguideParts />
    </>
  );
}

function StyleguideParts(): ReactElement {
  return (
    <div className="page-width py-12 md:py-16">
      <header className="max-w-measure">
        <h1 className="text-h1 md:text-h1-lg">Style guide</h1>
        <p className="mt-4 text-graphite">
          Internal reference for the parts GateQuest is built from, each shown
          in the light and dark theme. The page is not linked from the product.
          Every value on it is an example, and nothing here was read from X
          Layer.
        </p>
      </header>

      <nav aria-label="Style guide sections" className="mt-8">
        <ul className="flex flex-wrap gap-x-5 gap-y-2 text-control">
          {SECTIONS.map((section) => (
            <li key={section.id}>
              <a
                href={`#${section.id}`}
                className="rounded-chip text-graphite underline-offset-4 hover:text-ink hover:underline"
              >
                {section.title}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <div className="mt-12 space-y-14">
        <Section
          id="tokens"
          description="Values from docs/DESIGN.md, read back from the browser. Text variants (-ink) exist where the base color fails 4.5:1 for small text."
        >
          <TokenTable />
        </Section>

        <Section
          id="type"
          description="Geist Sans for every word. JetBrains Mono only for machine values: bits, packed bytes, addresses, circuit ids and block numbers."
        >
          <ThemePair>
            <SpecimenRow label="H1 desktop 52/56">
              <p className="text-h1-lg">Make logic move.</p>
            </SpecimenRow>
            <SpecimenRow label="H1 mobile 34/40">
              <p className="text-h1">Make logic move.</p>
            </SpecimenRow>
            <SpecimenRow label="H2 28/34">
              <p className="text-h2">Wire the loading gate</p>
            </SpecimenRow>
            <SpecimenRow label="H3 18/24">
              <p className="text-h3">Truth table</p>
            </SpecimenRow>
            <SpecimenRow label="Body 15/24">
              <p className="max-w-measure">
                Toggle both sensors. The door lifts only when sensor A and
                sensor B are on, because the circuit in the logic bay is an AND
                built from NAND gates.
              </p>
            </SpecimenRow>
            <SpecimenRow label="Control 14/20">
              <p className="text-control">Check on X Layer</p>
            </SpecimenRow>
            <SpecimenRow label="Metadata 13 and 12">
              <p className="text-meta text-graphite">Inputs packed LSB first</p>
              <p className="text-meta-sm text-graphite">
                Bit 0 is sensor A, bit 1 is sensor B
              </p>
            </SpecimenRow>
            <SpecimenRow label="Machine values">
              <p className="font-mono text-meta">A=1 B=0 → 0x01</p>
              <p className="font-mono text-meta">A=0 B=1 → 0x02</p>
            </SpecimenRow>
          </ThemePair>
        </Section>

        <Section
          id="shape"
          description="Radius follows hierarchy. Resting surfaces have a 1px rule and no shadow; only something lifted, like a gate being dragged, casts one."
        >
          <ThemePair>
            <DemoRow label="Radius">
              <div className="flex h-20 w-32 items-end rounded-panel border border-rule bg-paper p-2 text-meta-sm text-graphite">
                Panel 12px
              </div>
              <div className="flex h-10 items-center rounded-control border border-rule bg-tray px-3 text-meta-sm">
                Control 8px
              </div>
              <span className="rounded-chip border border-rule bg-paper px-1.5 text-meta-sm">
                Chip 4px
              </span>
            </DemoRow>
            <DemoRow label="Depth">
              <div className="h-20 w-40 rounded-panel border border-rule bg-paper p-3 text-meta-sm text-graphite">
                Resting panel
              </div>
              <div className="h-20 w-40 rounded-panel border border-rule bg-paper p-3 text-meta-sm text-graphite shadow-lift">
                Lifted while dragged
              </div>
            </DemoRow>
          </ThemePair>
        </Section>

        <Section
          id="buttons"
          description="A button says what happens. Loading keeps focus on the button and ignores further clicks."
        >
          <ThemePair>
            <DemoRow label="Primary">
              <Button variant="primary">Check on X Layer</Button>
              <Button variant="primary" icon={<Icons.IconChip />}>
                Install module
              </Button>
              <Button
                variant="primary"
                loading
                loadingLabel="Checking on X Layer"
              >
                Check on X Layer
              </Button>
              <Button variant="primary" disabled>
                Publish parent circuit
              </Button>
            </DemoRow>
            <DemoRow label="Secondary">
              <Button>Export draft</Button>
              <Button icon={<Icons.IconLink />}>Copy share link</Button>
              <Button loading>Export draft</Button>
              <Button disabled>Export draft</Button>
            </DemoRow>
            <DemoRow label="Quiet">
              <Button variant="quiet">Show a hint</Button>
              <Button variant="quiet" icon={<Icons.IconUndo />}>
                Undo
              </Button>
              <Button variant="quiet" disabled>
                Show a hint
              </Button>
            </DemoRow>
            <DemoRow label="Sizes">
              <Button size="sm">Small</Button>
              <Button>Medium</Button>
              <Button size="lg">Large</Button>
            </DemoRow>
            <DemoRow label="Loading on click">
              <LoadingButtonDemo />
            </DemoRow>
          </ThemePair>
        </Section>

        <Section
          id="icon-buttons"
          description="Every icon button has an accessible name. The tooltip repeats it with the shortcut."
        >
          <ThemePair>
            <DemoRow label="Editor toolbar">
              <IconButton label="Undo" shortcut={["Mod", "Z"]}>
                <Icons.IconUndo />
              </IconButton>
              <IconButton label="Redo" shortcut={["Shift", "Mod", "Z"]}>
                <Icons.IconRedo />
              </IconButton>
              <IconButton label="Zoom in" shortcut={["+"]}>
                <Icons.IconPlus />
              </IconButton>
              <IconButton label="Zoom out" shortcut={["-"]}>
                <Icons.IconMinus />
              </IconButton>
              <IconButton label="Fit board to view" shortcut={["0"]}>
                <Icons.IconFitView />
              </IconButton>
              <IconButton label="Delete selection" shortcut={["Delete"]}>
                <Icons.IconTrash />
              </IconButton>
            </DemoRow>
            <DemoRow label="Secondary, pressed and not, disabled">
              <IconButton label="Search modules" variant="secondary">
                <Icons.IconSearch />
              </IconButton>
              <IconButton label="List mode" variant="secondary" pressed>
                <Icons.IconList />
              </IconButton>
              <IconButton label="List mode" variant="secondary" pressed={false}>
                <Icons.IconList />
              </IconButton>
              <IconButton label="Redo" disabled>
                <Icons.IconRedo />
              </IconButton>
            </DemoRow>
            <DemoRow label="Sizes and primary">
              <IconButton label="Run" size="sm">
                <Icons.IconPlay />
              </IconButton>
              <IconButton label="Run">
                <Icons.IconPlay />
              </IconButton>
              <IconButton label="Run" size="lg">
                <Icons.IconPlay />
              </IconButton>
              <IconButton label="Run" variant="primary">
                <Icons.IconPlay />
              </IconButton>
            </DemoRow>
          </ThemePair>
        </Section>

        <Section
          id="switches"
          description="Machine toggles. The state is written as 1 / ON or 0 / OFF, and the hit area is at least 44px tall."
        >
          <ThemePair>
            <DemoRow label="Interactive">
              <SwitchDemo />
            </DemoRow>
            <DemoRow label="Large, for panels beside a machine">
              <SwitchDemo size="lg" />
            </DemoRow>
            <DemoRow label="On a scene's control rail">
              <RailSwitchDemo />
            </DemoRow>
            <DemoRow label="Label for screen readers only">
              <SwitchDemo hideLabel />
            </DemoRow>
            <DemoRow label="Disabled">
              <Switch label="Guard closed" checked={false} disabled />
              <Switch label="Guard closed" checked disabled />
            </DemoRow>
          </ThemePair>
        </Section>

        <Section
          id="tabs"
          description="Arrow keys, Home and End move between tabs. Hidden panels stay mounted, so the wiring board keeps its state."
        >
          <ThemePair>
            <DemoRow label="Full width, as in the phone tray">
              <Tabs
                label="Workshop tools"
                fit
                className="w-full"
                panelClassName="pt-4 text-graphite"
                items={[
                  {
                    id: "wire",
                    label: "Wire",
                    content:
                      "Palette and wiring board. Place NAND gates and modules, then connect pins.",
                  },
                  {
                    id: "test",
                    label: "Test",
                    content: "The truth table for the current draft.",
                  },
                  {
                    id: "x-layer",
                    label: "X Layer",
                    content:
                      "Your local result next to the X Layer result for the same inputs.",
                  },
                ]}
              />
            </DemoRow>
            <DemoRow label="Inline, with a disabled tab">
              <Tabs
                label="Module details"
                className="w-full"
                panelClassName="pt-4 text-graphite"
                items={[
                  {
                    id: "pins",
                    label: "Pins",
                    content: "Two inputs, one output.",
                  },
                  {
                    id: "netlist",
                    label: "Netlist",
                    content: "The decoded netlist, element by element.",
                  },
                  {
                    id: "publish",
                    label: "Publish",
                    content: "Publishing needs a connected wallet.",
                    disabled: true,
                  },
                ]}
              />
            </DemoRow>
          </ThemePair>
        </Section>

        <Section
          id="tooltips"
          description="Shown on hover after a short delay and on keyboard focus. Escape closes them, and the pointer can move onto them."
        >
          <ThemePair>
            <DemoRow label="On a button, with a shortcut">
              <Tooltip content="Add a NAND gate to the board" shortcut={["N"]}>
                <Button icon={<Icons.IconPlus />}>Add NAND</Button>
              </Tooltip>
            </DemoRow>
            <DemoRow label="Explaining a value">
              <Tooltip content="Inputs pack LSB first: A is bit 0, B is bit 1.">
                <button
                  type="button"
                  className="rounded-chip font-mono text-meta underline decoration-dotted underline-offset-4"
                >
                  0x01
                </button>
              </Tooltip>
            </DemoRow>
          </ThemePair>
        </Section>

        <Section
          id="source-labels"
          description="Every result names where it came from. Local labels are hollow with a dashed edge; chain labels are filled with a solid edge. Icons and words differ too, so color is never the only signal."
        >
          <ThemePair>
            <DemoRow label="Computed in this browser">
              {LOCAL_SOURCES.map((kind) => (
                <SourceLabel key={kind} source={kind} />
              ))}
            </DemoRow>
            <DemoRow label="Read from X Layer">
              {CHAIN_SOURCES.map((kind) => (
                <SourceLabel key={kind} source={kind} />
              ))}
            </DemoRow>
            <DemoRow label="Read states">
              {READ_STATES.map((kind) => (
                <SourceLabel key={kind} source={kind} />
              ))}
            </DemoRow>
            <DemoRow label="Small">
              {[...LOCAL_SOURCES, ...CHAIN_SOURCES, ...READ_STATES].map(
                (kind) => (
                  <SourceLabel key={kind} source={kind} size="sm" />
                ),
              )}
            </DemoRow>
          </ThemePair>
        </Section>

        <Section
          id="values"
          description="Bits are 1, 0 or ? by shape as well as color. Long hex values are cut in the middle, with the full value in the title and the copy button."
        >
          <ThemePair>
            <DemoRow label="Value pills">
              <ValuePill value={1} label="Sensor A" />
              <ValuePill value={0} label="Sensor B" />
              <ValuePill value={null} label="Output" />
              <ValuePill value={1} size="sm" />
              <ValuePill value={0} size="sm" />
              <ValuePill value={null} size="sm" />
            </DemoRow>
            <DemoRow label="Address">
              <HexValue value={EXAMPLE_ADDRESS} label="example address" />
            </DemoRow>
            <DemoRow label="Calldata, linked">
              <HexValue
                value={EXAMPLE_CALLDATA}
                label="example calldata"
                head={8}
                tail={6}
                href="https://example.com/"
              />
            </DemoRow>
            <DemoRow label="Short values stay whole">
              <HexValue value="0x03" label="packed inputs" copy={false} />
            </DemoRow>
            <DemoRow label="Copy buttons">
              <CopyButton value={EXAMPLE_ADDRESS} label="example address" />
              <CopyButton
                value={EXAMPLE_ADDRESS}
                label="example address"
                variant="text"
              />
            </DemoRow>
          </ThemePair>
        </Section>

        <Section
          id="panels"
          description="Plain surfaces for tables and forms. The boldness lives in the machine and the chips, not here."
        >
          <ThemePair>
            <Panel
              titleAs="h3"
              title="Truth table"
              description="Four rows, one per input pair."
              actions={<Button size="sm">Run every row</Button>}
            >
              <p className="text-graphite">
                Paper panel with a title, a description and an action.
              </p>
            </Panel>
            <Panel tone="tray" titleAs="h3" title="Palette">
              <div className="flex flex-wrap gap-2">
                <Button size="sm" icon={<Icons.IconNand />}>
                  NAND
                </Button>
                <Button size="sm" icon={<Icons.IconChip />}>
                  Module
                </Button>
              </div>
            </Panel>
            <Panel>
              <p className="text-graphite">A panel without a header.</p>
            </Panel>
          </ThemePair>
        </Section>

        <Section
          id="notices"
          description="A notice says what happened and what to do next. It never apologizes."
        >
          <ThemePair>
            <Notice tone="info" title="Drafts stay in this browser.">
              Export the circuit to keep a copy, or publish it with your wallet.
            </Notice>
            <Notice tone="caution" title="X Layer has not answered yet.">
              The local preview keeps running. The X Layer result appears here
              when it arrives.
            </Notice>
            <Notice
              tone="fault"
              title="The X Layer read timed out."
              action={<Button size="sm">Retry</Button>}
            >
              No result is shown in its place. Check your connection, then
              retry.
            </Notice>
            <Notice tone="pass" title="All four rows match.">
              Your circuit gives the expected output for every input pair.
            </Notice>
            <DismissibleNoticeDemo />
          </ThemePair>
        </Section>

        <Section
          id="keys"
          description="Key caps use the UI face. Mod shows as ⌘ on Apple devices and Ctrl elsewhere."
        >
          <ThemePair>
            <DemoRow label="Single keys">
              <Kbd>Esc</Kbd>
              <Kbd>Enter</Kbd>
              <Kbd>Tab</Kbd>
            </DemoRow>
            <DemoRow label="Shortcuts">
              <Shortcut keys={["Mod", "Z"]} />
              <Shortcut keys={["Shift", "Mod", "Z"]} />
              <Shortcut keys={["Delete"]} />
              <Shortcut keys={["+"]} />
              <Shortcut keys={["-"]} />
              <Shortcut keys={["0"]} />
            </DemoRow>
          </ThemePair>
        </Section>

        <Section
          id="icons"
          description="Drawn for GateQuest on a 24px grid with a 1.5px stroke. Decorative by default: the control around an icon carries its name."
        >
          <ThemePair>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {ICON_ENTRIES.map(([name, Icon]) => (
                <li
                  key={name}
                  className="flex min-w-0 items-center gap-3 rounded-control border border-rule bg-paper px-3 py-2"
                >
                  <Icon size={20} className="shrink-0" />
                  <code className="truncate text-meta-sm text-graphite">
                    {name}
                  </code>
                </li>
              ))}
            </ul>
          </ThemePair>
        </Section>
      </div>
    </div>
  );
}
