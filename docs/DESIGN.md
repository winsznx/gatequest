# GateQuest design system

The subject is a logic workbench for electronics and computer-engineering learners. The look is a science-museum exhibit you can operate: a small machine on a bench, a glass panel showing the logic inside, and a schematic you wire by hand. The machine is the hero of every screen. Everything around it stays quiet.

## Principles

1. **The machine comes first.** Every route that teaches opens with an operable machine. Toggles work before any explanation is read.
2. **Truth is labelled in words.** Every output names its source (`Local draft`, `X Layer reference`, `Your published circuit`, `Composed on X Layer`). Color is a second channel, never the only one.
3. **Schematic honesty.** Gates are drawn as real distinctive-shape NAND symbols with an inversion bubble. Wires are orthogonal. Pin values show as `1`, `0` or `?` tags, not just color.
4. **Physical vernacular, used once.** Published modules look like DIP chips (dark body, pin legs on both sides, a notch, the circuit id printed on top) and plug into a socket on the machine's logic bay. This chip-and-socket metaphor and the machine illustration are where the boldness goes. Panels, tables and forms are plain.
5. **Motion answers a cause.** Doors slide because an output changed. A pulse runs along a wire because an input flipped. Nothing animates on page load except the hero machine's belt, which is itself the product.

## Color tokens

PRD-locked base values, plus text-safe variants where the base fails WCAG 4.5:1 for small text (ratios measured against the light bench `#F6F3EA` / dark bench `#11171D`).

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bench` | `#F6F3EA` | `#11171D` | page background |
| `--paper` | `#FFFFFF` | `#202932` | panels, editor canvas |
| `--tray` | `#EAE6DA` | `#2D3A44` | raised surfaces, palette, selected rows |
| `--ink` | `#1E2A35` | `#E9F0EF` | body text, scene outlines |
| `--graphite` | `#5A6870` (5.19:1) | `#A1B8BB` | secondary text (PRD `#64737B` is 4.42:1 on bench, so text uses the darker step) |
| `--rule` | `#D8DDD9` | `#36505A` | 1px borders and dividers |
| `--signal-hi` | `#168D9A` | `#168D9A` | value 1 / ON fills, active wires, lit lamps |
| `--signal-hi-ink` | `#0E6F79` (5.30:1) | `#4FC3CF` (8.62:1) | cyan text, primary button background (light), focus ring |
| `--signal-lo` | `#6B7E88` (3.81:1) | `#8296A0` | value 0 / OFF wires and pins (3:1 minimum for graphics) |
| `--caution` | `#EAAB4D` | `#EAAB4D` | pending, floating `?`, warning lamps (fill only in light) |
| `--caution-ink` | `#8A5A12` | `#F0C27A` | amber text |
| `--fault` | `#C64848` | `#C64848` | error fills and icons |
| `--fault-ink` | `#A63A3A` | `#E07A7A` | error text |
| `--pass` | `#2A7D65` | `#2A7D65` | positive fills |
| `--pass-ink` | `#22694F` | `#5DBB98` | positive text |

Scene-only colors (never used for UI chrome): `--steel` `#B9C3C6` / `#4A5A64`, `--steel-deep` `#8E9BA0` / `#3A4852`, `--kraft` `#C9A27A` / `#9C7B58` (parcels), `--glass` `color-mix(in oklab, var(--signal-hi) 8%, transparent)`.

Primary buttons: `--signal-hi-ink` background with white text in light mode (5.88:1); `--signal-hi-ink` background with `--bench` text in dark mode (8.62:1).

Tailwind v4 maps each token in `@theme inline` (`--color-bench: var(--bench)` and so on), so classes read `bg-bench text-ink border-rule text-signal-hi-ink`.

Theme switching sets `data-theme="light|dark"` on `<html>` before first paint (inline script; see `node_modules/next/dist/docs/01-app/02-guides/preventing-flash-before-hydration.md`), falling back to `prefers-color-scheme`.

## Type

- **Geist Sans** for all UI and headlines. **JetBrains Mono** only for machine values: bits, packed bytes, addresses, circuit ids, block numbers, calldata. Never for decorative labels.
- Scale: H1 52/56px desktop, 34/40px mobile, weight 600, tracking -0.02em. H2 28/34px. H3 18/24px weight 600. Body 15/24px. Controls 14/20px weight 500. Metadata 12–13px.
- Sentence case everywhere. No all-caps labels, no eyebrow labels above headings, no arrows appended to button text.
- Line length under 72 characters for prose: `max-w-measure` (32em, about 68 characters of Geist at any size). `ch` is the width of "0", which is wider than most Geist letters, so `65ch` let 15px prose run to 90 characters.

## Space, shape, depth

- 8px spacing rhythm (Tailwind steps 2, 4, 6, 8, 12…). Editor grid snaps at 12px.
- Radius by hierarchy: `--r-panel` 12px (panels, scene frame), `--r-control` 8px (buttons, inputs, tabs), `--r-chip` 4px (tags, value pills). Not one radius for everything.
- 1px `--rule` borders. No drop shadows on resting panels. Only a lifted element (a gate being dragged, an open popover) gets a shadow.
- No gradients over circuitry or text.

## Layout

Desktop workshop (≥1280px): scene 35%, wiring board 45%, inspector 20% (at least 15rem), with the cause-and-effect strip pinned below. The board takes the larger share so every mission opens, and its worked solution loads, with all parts in view at the legible board scale (0.75, 9px labels). At the earlier 50/30/20 split a 1280 to 1440px board was about 350 to 406px wide, which left the output terminal off the board and made "Fit the circuit" shrink labels to about 6px (design review, 2026-10-19; `apps/web/lib/mission-boards.test.ts` holds the missions to this).

```text
┌ GateQuest ─ Play  Modules  Import  Proof ───────────────────── theme  wallet ┐
├──────────────────────────┬─────────────────────────────┬─────────────────────┤
│ Machine scene            │ Wiring board                │ Inspector           │
│ belt, sensors, logic     │ palette  canvas             │ truth table         │
│ bay, gate; toggles here  │ (NAND, modules)             │ source + X Layer    │
├──────────────────────────┴─────────────────────────────┴─────────────────────┤
│ Sensor A=1 · Sensor B=0 → Circuit output 0 → Gate closed (local preview)     │
└──────────────────────────────────────────────────────────────────────────────┘
```

900–1279px: scene on top at full width, board and inspector side by side below. Under 900px: scene on top, then a tray with tabs `Wire`, `Test`, `X Layer`, and the tray modules' credits after the tabs; the strip stays pinned at the bottom. At 375px every core task (toggle sensors, read the source, share) works without horizontal scrolling, and wiring uses tap-to-connect with a pin picker.

On a mission whose payoff is a REF composition (the press and the half adder), the X Layer tools (the compiled netlist, publishing and the prepublished parent) sit under the wiring board in the wide column from 900px up, and the inspector keeps the truth table and hints. Starting a run on X Layer brings the machine into view.

Content is left-aligned. The scene is centred in its frame.

## The machine scenes

Flat SVG technical illustration with 1.5px `--ink` outlines, steel bodies, kraft parcels, cyan lamps. One machine per scene, at most a few moving parts.

- **Loading gate (Mission 1, AND):** belt left to right, two sensor posts A and B with lamps and large toggle switches, a logic bay with a socket in the middle, a door on the right. Output 1 lifts the door and parcels pass; 0 keeps it down and the parcel waits; `null` freezes the door and lights an amber "No signal" lamp on the bay. Empty socket reads "No logic installed".
- **Diverter (Mission 2, XOR):** a fork with a flap; output 1 swings parcels to the right lane.
- **Stamping press (machine 2, parent REF):** guard closed, left button, right button; the press fires only when all three are on. It is driven by a deployed parent circuit that uses another author's AND module twice through `REF`.

Every scene shows two separate output readouts when chain data exists: the local lamp and an "X Layer" readout with the returned bit and block number. On mismatch the readouts split and turn `--fault` with text, and the scene freezes rather than picking one.

Motion: door spring 350–450ms, flap 300ms, press slam 220ms with a short settle, wire pulse 250ms from input to output. Belt motion runs only while a parcel is moving, pauses when the tab is hidden, and is replaced by instant state changes under `prefers-reduced-motion`.

## Editor

- Canvas on `--paper` with a 12px dot grid in `--rule`.
- NAND: distinctive-shape symbol with bubble, label "NAND 2" below. Input pins are hollow squares on the left, output pins are filled circles on the right; shapes differ so direction never depends on color.
- Wires orthogonal, 2px; value 1 `--signal-hi`, value 0 `--signal-lo`, floating `--caution` dashed. A small value tag sits at each input pin. Selected wire gets a 4px halo in `--signal-hi-ink` at 30% opacity.
- Connect: click or tap an output pin, then an input pin. Invalid targets dim; an invalid attempt shows a short non-blocking notice with the reason ("This pin already has an input. Remove that wire first."). Escape cancels.
- Keyboard: Tab through gates and pins, Enter/Space to pick and connect, Delete removes the selection, Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z, +/- zoom, 0 fits. A list mode shows every gate input as a select box of available sources, so wiring never requires dragging.

## Components

`Button` (primary, secondary, quiet; loading and disabled states), `IconButton` (always with an accessible name), `Switch` (machine toggles: large hit area, shows `1 / ON` or `0 / OFF` in text), `Tabs`, `Tooltip` (shows shortcut), `SourceLabel` (the five source classes from ARCHITECTURE.md, each with its own icon and words), `ValuePill` (mono `0`/`1`/`?`), `HexValue` (mono, middle-truncated with copy), `CopyButton`, `ChipModule` (the DIP chip), `Panel`, `Notice` (info, caution, fault; says what happened and what to do), `Kbd`.

## Copy

Plain verbs, sentence case, no filler. A button says what happens ("Check on X Layer", "Install module", "Publish parent circuit"), and the confirmation reuses the verb ("Published"). Errors say what happened and the next action, and never apologize. Never invent users, counts, ratings or activity. Modules are credited to the address that owns them on chain and the processor they live on, never to an invented person.

## Accessibility floor

Visible focus ring (2px `--signal-hi-ink`, 2px offset) on every interactive element, and on every element that takes focus by script. Full keyboard path for the core task. A control keeps focus while its own action runs, and focus never scrolls under the sticky strip. On phones every control is at least 44px tall. `prefers-reduced-motion` respected. Text contrast 4.5:1, graphics 3:1. Scenes have an accessible text equivalent that is generated from the same evaluation object as the animation. No autoplay audio.
