import type { Metadata } from "next";
import type { ReactElement } from "react";
import { ProcessorSetup } from "@/components/setup/processor-setup";

export const metadata: Metadata = {
  title: "Set up GateQuest's processor",
  description:
    "Create GateQuest's own TapeOut processor on X Layer from your wallet, once.",
  // A one-time tool for whoever sets GateQuest up; it is linked from nowhere and kept out of search.
  robots: { index: false, follow: false },
};

export default function ProcessorSetupPage(): ReactElement {
  return <ProcessorSetup />;
}
