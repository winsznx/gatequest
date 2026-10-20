import { type DragEvent, useState } from "react";

export interface FileDropHandlers {
  onDragEnter: (event: DragEvent<HTMLElement>) => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDragLeave: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
}

export interface FileDrop {
  /** A file is being dragged over the target. */
  active: boolean;
  handlers: FileDropHandlers;
}

function carriesFiles(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes("Files");
}

/** Drag-and-drop for one file. Dropping anything that is not a file is ignored. */
export function useFileDrop(onFile: (file: File) => void): FileDrop {
  const [active, setActive] = useState(false);

  function accept(event: DragEvent<HTMLElement>): void {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setActive(true);
  }

  return {
    active,
    handlers: {
      onDragEnter: accept,
      onDragOver: accept,
      onDragLeave: (event) => {
        // Moving onto a child fires dragleave on the target too; only leaving it counts.
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        setActive(false);
      },
      onDrop: (event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        setActive(false);
        const [file] = Array.from(event.dataTransfer.files);
        if (file) onFile(file);
      },
    },
  };
}
