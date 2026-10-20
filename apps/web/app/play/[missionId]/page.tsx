import { MISSIONS } from "@gatequest/content";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactElement } from "react";
import { FreeWorkshop } from "@/components/workshop/free-workshop";
import { MissionWorkshop } from "@/components/workshop/mission-workshop";
import { FREE_PLAY, missionFor } from "@/lib/play-routes";

export function generateStaticParams(): { missionId: string }[] {
  return [
    ...MISSIONS.map((mission) => ({ missionId: mission.id })),
    { missionId: FREE_PLAY },
  ];
}

export async function generateMetadata({
  params,
}: PageProps<"/play/[missionId]">): Promise<Metadata> {
  const { missionId } = await params;
  if (missionId === FREE_PLAY) {
    return {
      title: "Free play",
      description:
        "Wire and test a circuit you imported from CircuitVerse, on a signal board that runs in your browser.",
    };
  }
  const mission = missionFor(missionId);
  if (mission === undefined) return {};
  return { title: mission.title, description: mission.summary };
}

/**
 * generateStaticParams lists every workshop, so each one is built ahead with its id known.
 * An unknown id is read before anything renders, so notFound() still sets a 404 status.
 */
export default async function PlayPage({
  params,
}: PageProps<"/play/[missionId]">): Promise<ReactElement> {
  const { missionId } = await params;
  if (missionId === FREE_PLAY) return <FreeWorkshop />;
  const mission = missionFor(missionId);
  if (mission === undefined) notFound();
  return <MissionWorkshop key={mission.id} missionId={mission.id} />;
}
