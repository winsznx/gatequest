import type { Metadata } from "next";
import type { ReactElement } from "react";
import { StyleguideNav } from "../styleguide-nav";
import { MachinesStyleguide } from "./machines-styleguide";

export const metadata: Metadata = {
  title: "Machine scenes",
  description:
    "Example states of the GateQuest machine scenes for design review.",
  robots: { index: false, follow: false },
};

export default function MachinesStyleguidePage(): ReactElement {
  return (
    <>
      <StyleguideNav current="/styleguide/machines" />
      <MachinesStyleguide />
    </>
  );
}
