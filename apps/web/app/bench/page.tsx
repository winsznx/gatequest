import type { Metadata } from "next";
import { type ReactElement, Suspense } from "react";
import { HomeIntro } from "@/components/home/home-intro";
import { HomeNext } from "@/components/home/home-next";
import { HomeWorkbench } from "@/components/home/home-workbench";
import { HomeWorkbenchFromLink } from "@/components/home/home-workbench-from-link";

export const metadata: Metadata = {
  title: "Module bench",
  description:
    "Flip the sensors on a loading gate, plug in a circuit someone published on X Layer, and watch the gate follow its live answer.",
};

export default function BenchPage({
  searchParams,
}: PageProps<"/bench">): ReactElement {
  const intro = <HomeIntro />;
  return (
    <>
      {/* The prerendered shell holds the bench with an empty bay. Each request streams in the bench for its own ?module= or ?cpu=&id= link, which the browser hydrates. */}
      <Suspense
        fallback={<HomeWorkbench intro={intro} link={{ kind: "none" }} />}
      >
        <HomeWorkbenchFromLink intro={intro} searchParams={searchParams} />
      </Suspense>
      <HomeNext />
    </>
  );
}
