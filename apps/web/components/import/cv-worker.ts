import { type CvRequest, createCvWork } from "./cv-work";

/** The Web Worker that parses and imports CircuitVerse files off the page's main thread. */
const work = createCvWork();

self.addEventListener("message", (event: MessageEvent<CvRequest>) => {
  self.postMessage(work(event.data));
});
