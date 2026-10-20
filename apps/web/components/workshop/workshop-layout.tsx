"use client";

import type { ReactElement, ReactNode } from "react";
import { Tabs } from "@/components/ui/tabs";
import { useMediaQuery } from "./use-browser";

export type WorkshopTab = "wire" | "test" | "xlayer";

/** From here up the board and inspector sit side by side; below it they share a tabbed tray. */
const SIDE_BY_SIDE = "(min-width: 900px)";

/**
 * The scene keeps its full width until its 16:9 drawing, rail and readouts would be
 * taller than the viewport left under the header and strip; then it narrows, centred.
 */
export const SCENE_CLASS =
  "mx-auto w-full max-w-[max(20rem,calc((100dvh_-_22rem)*16/9))]";

/** The wiring board's height in the mobile Wire tab, and beside the inspector from 900px. */
export const BOARD_CLASS =
  "h-[clamp(22rem,62dvh,34rem)] overflow-hidden rounded-panel border border-rule min-[900px]:h-[clamp(28rem,calc(100dvh_-_15rem),46rem)]";

const TAB_IDS: readonly WorkshopTab[] = ["wire", "test", "xlayer"];

function isWorkshopTab(id: string): id is WorkshopTab {
  return TAB_IDS.some((tab) => tab === id);
}

interface WorkshopLayoutProps {
  header: ReactNode;
  scene: ReactNode;
  /** The wiring board and its draft controls. */
  board: ReactNode;
  /** Truth table, cases and hints. */
  test: ReactNode;
  /** The X Layer comparison or the compiled netlist. */
  xlayer: ReactNode;
  /**
   * Where the X Layer tools sit beside the board: under it, in the wide column, for a mission whose
   * payoff is publishing and running on X Layer, or in the narrow inspector under the truth table.
   */
  xlayerUnderBoard?: boolean;
  /** Notes about the parts in the tray: under the scene beside the board, under the tabs on a phone. */
  credits?: ReactNode;
  strip: ReactNode;
  tab: WorkshopTab;
  onTabChange: (tab: WorkshopTab) => void;
}

/**
 * DESIGN.md's workshop: at 1280px and up the scene, board and inspector share one row
 * (35/45/20, the inspector at least 15rem), so every mission's board, starter and worked
 * solution alike, shows all its parts at the legible scale; from 900px the scene spans the
 * top and the board and inspector sit under it; below that the board and inspector move
 * into a tray with Wire, Test and X Layer tabs, and the tray's credits follow the tabs instead
 * of standing between the scene and them. The cause-and-effect strip stays pinned to the bottom
 * of the viewport throughout.
 */
export function WorkshopLayout({
  header,
  scene,
  board,
  test,
  xlayer,
  xlayerUnderBoard = false,
  credits,
  strip,
  tab,
  onTabChange,
}: WorkshopLayoutProps): ReactElement {
  // The server cannot know the viewport, so the tools render once the browser can say
  // which arrangement fits, instead of flashing the wrong one.
  const sideBySide = useMediaQuery(SIDE_BY_SIDE);

  return (
    <div className="flex flex-1 flex-col">
      {header}
      <div className="page-width grid flex-1 content-start gap-4 pb-6 min-[900px]:grid-cols-2 xl:grid-cols-[minmax(0,7fr)_minmax(0,9fr)_minmax(15rem,4fr)]">
        <div className="min-w-0 space-y-5 min-[900px]:col-span-2 xl:col-span-1">
          {scene}
          {sideBySide ? credits : null}
        </div>
        {sideBySide === null ? (
          <div
            aria-hidden="true"
            className="min-h-96 rounded-panel border border-dashed border-rule min-[900px]:col-span-2"
          />
        ) : sideBySide ? (
          <>
            <div className="min-w-0 space-y-4">
              <section aria-label="Wiring board" className="min-w-0">
                {board}
              </section>
              {xlayerUnderBoard ? xlayer : null}
            </div>
            <section aria-label="Inspector" className="min-w-0 space-y-4">
              {test}
              {xlayerUnderBoard ? null : xlayer}
            </section>
          </>
        ) : (
          <div className="min-w-0 space-y-6">
            <Tabs
              label="Workshop tools"
              fit
              value={tab}
              onValueChange={(id) => {
                if (isWorkshopTab(id)) onTabChange(id);
              }}
              className="min-w-0"
              panelClassName="space-y-4 rounded-panel pt-4"
              items={[
                { id: "wire", label: "Wire", content: board },
                { id: "test", label: "Test", content: test },
                { id: "xlayer", label: "X Layer", content: xlayer },
              ]}
            />
            {credits}
          </div>
        )}
      </div>
      {strip}
    </div>
  );
}
