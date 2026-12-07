import type { Metadata } from "next";
import type { ReactElement } from "react";
import { AdderScreen } from "@/components/landing/adder-screen";
import { CloseScreen } from "@/components/landing/close-screen";
import { HeroScreen } from "@/components/landing/hero-screen";
import { ProblemScreen } from "@/components/landing/problem-screen";
import { SourcesScreen } from "@/components/landing/sources-screen";
import { StepsScreen } from "@/components/landing/steps-screen";
import { TeachersScreen } from "@/components/landing/teachers-screen";

export const metadata: Metadata = {
  description:
    "A digital logic lab on X Layer: wire logic from NAND gates, watch it run a machine, and plug in circuits other people published. No wallet, no sign-up.",
};

export default function HomePage(): ReactElement {
  return (
    <>
      <HeroScreen />
      <ProblemScreen />
      <StepsScreen />
      <AdderScreen />
      <SourcesScreen />
      <TeachersScreen />
      <CloseScreen />
    </>
  );
}
