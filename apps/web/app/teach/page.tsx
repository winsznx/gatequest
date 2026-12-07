import type { Metadata } from "next";
import type { ReactElement } from "react";
import { TeacherStudio } from "@/components/classroom/teacher-studio";

export const metadata: Metadata = {
  title: "For teachers",
  description:
    "Assign GateQuest missions to a class with one link, and see who passed and which cases tripped them up, without student accounts.",
};

export default function TeachPage(): ReactElement {
  return (
    <div className="page-width py-10 md:py-14">
      <header className="max-w-measure">
        <h1 className="text-h1 md:text-h1-lg">For teachers</h1>
        <p className="mt-4 text-graphite">
          Pick missions, send one link, and collect a short progress code from
          each student. You see who passed every case and which input
          combinations tripped the class up. Students need no account and no
          wallet, and nothing about them is stored on a server.
        </p>
      </header>
      <TeacherStudio />
    </div>
  );
}
