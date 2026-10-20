import type { Metadata } from "next";
import type { ReactElement } from "react";
import { StyleguideNav } from "../styleguide-nav";
import { EditorPlayground } from "./editor-playground";

export const metadata: Metadata = {
  title: "Editor style guide",
  robots: { index: false, follow: false },
};

export default function EditorStyleguidePage(): ReactElement {
  return (
    <>
      <StyleguideNav current="/styleguide/editor" />
      <div className="page-width py-12 md:py-16">
        <header className="max-w-measure">
          <h1 className="text-h1 md:text-h1-lg">Circuit editor</h1>
          <p className="mt-4 text-graphite">
            Example editor for design review. It wires the Mission 1 starter
            circuit and evaluates it in this browser. Nothing on this page is
            read from or sent to X Layer.
          </p>
        </header>
        <EditorPlayground />
      </div>
    </>
  );
}
