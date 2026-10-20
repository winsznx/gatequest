import type { Circuit, CircuitNode, ModuleBinding } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import {
  circuitBounds,
  FIT_LEGIBLE_SCALE,
  FIT_MAX_SCALE,
  fitViewBox,
  GRID,
  nextFreeSlot,
  nodeFootprint,
  nodeGeometry,
  offViewSentence,
  offViewSide,
  panViewBox,
  pinPosition,
  rectsIntersect,
  snap,
  snapPoint,
  terminalWidth,
  zoomViewBox,
} from "./editor-geometry";

/** Placeholder processor from the TAP-02 vectors; local fixtures only. */
const FIXTURE_CPU = "0x00000000000000000000000000000000000000aa";

function binding(nIn: number, nOut: number): ModuleBinding {
  return {
    chainId: 196,
    cpu: FIXTURE_CPU,
    circuitId: "1",
    nIn,
    nOut,
    label: "Adder",
    inputNames: Array.from({ length: nIn }, (_, i) => `in ${i}`),
    outputNames: Array.from({ length: nOut }, (_, i) => `out ${i}`),
  };
}

function input(
  id: string,
  index: number,
  label: string,
  y: number,
): CircuitNode {
  return { id, kind: "INPUT", name: id, label, index, position: { x: 0, y } };
}

function output(
  id: string,
  index: number,
  label: string,
  x: number,
  y: number,
): CircuitNode {
  return { id, kind: "OUTPUT", name: id, label, index, position: { x, y } };
}

function nand(id: string, x = 0, y = 0): CircuitNode {
  return { id, kind: "NAND", position: { x, y } };
}

function chip(id: string, nIn: number, nOut: number): CircuitNode {
  return {
    id,
    kind: "MODULE",
    module: binding(nIn, nOut),
    position: { x: 0, y: 0 },
  };
}

function missionOne(): Circuit {
  return {
    schemaVersion: 1,
    id: "mission-1",
    name: "Loading gate",
    nodes: [
      input("sensorA", 0, "Sensor A", 0),
      input("sensorB", 1, "Sensor B", 120),
      output("gateOpen", 0, "Gate", 480, 60),
    ],
    wires: [],
  };
}

function rightEdge(node: CircuitNode): number {
  const footprint = nodeFootprint(node);
  return footprint.x + footprint.width;
}

describe("snap", () => {
  it("rounds to the nearest 12px grid line", () => {
    // #when
    const snapped = [0, 5, 6, 17, 18, 30, -5, -7].map(snap);

    // #then
    expect(snapped).toEqual([0, 0, 12, 12, 24, 36, 0, -12]);
  });

  it("never returns negative zero", () => {
    // #then
    expect(Object.is(snap(-1), 0)).toBe(true);
  });

  it("snaps both coordinates of a point", () => {
    // #then
    expect(snapPoint({ x: 13, y: -19 })).toEqual({ x: 12, y: -24 });
  });
});

describe("nodeGeometry", () => {
  it("puts NAND inputs on the left and the output on the right", () => {
    // #when
    const geometry = nodeGeometry(nand("nand-1"));

    // #then
    expect(geometry).toEqual({
      width: 72,
      height: 48,
      pins: { a: { x: 0, y: 12 }, b: { x: 0, y: 36 }, out: { x: 72, y: 24 } },
    });
  });

  it("puts an input terminal's pin on its right edge and an output terminal's on its left", () => {
    // #when
    const sensor = nodeGeometry(input("s", 0, "Sensor A", 0));
    const gate = nodeGeometry(output("g", 0, "Gate", 0, 0));

    // #then
    expect([sensor.pins, gate.pins]).toEqual([
      { out: { x: sensor.width, y: 24 } },
      { in: { x: 0, y: 24 } },
    ]);
  });

  it("lines module inputs up on the left edge and centres outputs on the right", () => {
    // #when
    const geometry = nodeGeometry(chip("module-1", 3, 1));

    // #then
    expect(geometry).toMatchObject({
      height: 96,
      pins: {
        i0: { x: 0, y: 24 },
        i1: { x: 0, y: 48 },
        i2: { x: 0, y: 72 },
        o0: { x: geometry.width, y: 48 },
      },
    });
  });

  it("keeps every size and pin of every kind on the grid and inside the body", () => {
    // #given
    const nodes: CircuitNode[] = [
      nand("nand-1"),
      input("s", 0, "Guard closed", 0),
      output("g", 0, "Press fires", 0, 0),
    ];
    for (let nIn = 0; nIn <= 5; nIn++) {
      for (let nOut = 1; nOut <= 4; nOut++) {
        nodes.push(chip(`m-${nIn}-${nOut}`, nIn, nOut));
      }
    }

    // #when
    const offGrid = nodes.flatMap((node) => {
      const { width, height, pins } = nodeGeometry(node);
      const problems: string[] = [];
      if (width % GRID !== 0 || height % GRID !== 0)
        problems.push(`${node.id} size`);
      for (const [pin, point] of Object.entries(pins)) {
        const onGrid = point.x % GRID === 0 && point.y % GRID === 0;
        const inside = point.y > 0 && point.y < height;
        if (!onGrid || !inside) problems.push(`${node.id}:${pin}`);
      }
      return problems;
    });

    // #then
    expect(offGrid).toEqual([]);
  });

  it("widens terminals for longer labels", () => {
    // #then
    expect(terminalWidth("Gate")).toBeLessThan(terminalWidth("Guard closed"));
  });

  it("caps terminal width for very long labels", () => {
    // #then
    expect(terminalWidth("x".repeat(60))).toBe(terminalWidth("x".repeat(20)));
  });
});

describe("pinPosition", () => {
  it("offsets a pin by the node position", () => {
    // #then
    expect(pinPosition(nand("nand-1", 120, 48), "b")).toEqual({
      x: 120,
      y: 84,
    });
  });

  it("offsets a pin by an explicit origin while the part is being dragged", () => {
    // #then
    expect(pinPosition(nand("nand-1", 120, 48), "out", { x: 0, y: 0 })).toEqual(
      {
        x: 72,
        y: 24,
      },
    );
  });

  it("returns undefined for a pin the part does not have", () => {
    // #then
    expect(pinPosition(nand("nand-1"), "c")).toBeUndefined();
  });
});

describe("nextFreeSlot", () => {
  it("starts at the origin on an empty board", () => {
    // #given
    const empty: Circuit = { ...missionOne(), nodes: [] };

    // #then
    expect(nextFreeSlot(empty, nand("nand-1"))).toEqual({ x: 0, y: 0 });
  });

  it("places the first gate between the inputs and the output", () => {
    // #given
    const circuit = missionOne();
    const [sensorA, sensorB, gate] = circuit.nodes;
    if (!sensorA || !sensorB || !gate)
      throw new Error("fixture lost a terminal");

    // #when
    const slot = nextFreeSlot(circuit, nand("nand-1"));

    // #then
    expect(slot.x).toBeGreaterThan(
      Math.max(rightEdge(sensorA), rightEdge(sensorB)),
    );
    expect(slot.x + nodeGeometry(nand("probe")).width).toBeLessThan(
      gate.position.x,
    );
  });

  it("places a second gate to the right of the first, the way the signal flows", () => {
    // #given
    const circuit = missionOne();
    const first = {
      ...nand("nand-1"),
      position: nextFreeSlot(circuit, nand("nand-1")),
    };

    // #when
    const second = nextFreeSlot(
      { ...circuit, nodes: [...circuit.nodes, first] },
      nand("nand-2"),
    );

    // #then
    expect(second).toEqual({ x: second.x, y: first.position.y });
    expect(second.x).toBeGreaterThan(first.position.x);
  });

  it("keeps a new part and its input tags clear of boxes it must avoid", () => {
    // #given
    const circuit = missionOne();
    const wire = { x: 167, y: -100, width: 2, height: 400 };

    // #when
    const slot = nextFreeSlot(circuit, nand("nand-1"), [wire]);

    // #then
    expect(slot.x - 2 * GRID).toBeGreaterThan(wire.x + wire.width);
  });

  it("never overlaps existing parts and stays on the grid", () => {
    // #given
    let circuit = missionOne();
    const problems: string[] = [];

    // #when
    for (let i = 1; i <= 14; i++) {
      const draft = i % 4 === 0 ? chip(`module-${i}`, 3, 2) : nand(`nand-${i}`);
      const placed = { ...draft, position: nextFreeSlot(circuit, draft) };
      if (placed.position.x % GRID !== 0 || placed.position.y % GRID !== 0) {
        problems.push(`${placed.id} off grid`);
      }
      for (const other of circuit.nodes) {
        if (rectsIntersect(nodeFootprint(other), nodeFootprint(placed))) {
          problems.push(`${placed.id} overlaps ${other.id}`);
        }
      }
      circuit = { ...circuit, nodes: [...circuit.nodes, placed] };
    }

    // #then
    expect(problems).toEqual([]);
  });
});

describe("fitViewBox", () => {
  it("frames every part with a margin", () => {
    // #given
    const bounds = circuitBounds(missionOne().nodes);
    if (!bounds) throw new Error("expected bounds");

    // #when
    const view = fitViewBox(bounds);

    // #then
    expect({
      left: view.x < bounds.x,
      top: view.y < bounds.y,
      right: view.x + view.width > bounds.x + bounds.width,
      bottom: view.y + view.height > bounds.y + bounds.height,
    }).toEqual({ left: true, top: true, right: true, bottom: true });
  });

  it("keeps a tiny circuit at a readable size, centred", () => {
    // #when
    const view = fitViewBox({ x: 0, y: 0, width: 72, height: 48 });

    // #then
    expect(view).toEqual({ x: -144, y: -96, width: 360, height: 240 });
  });

  it("frames the origin when the board is empty", () => {
    // #then
    expect(fitViewBox(null)).toEqual({
      x: -180,
      y: -120,
      width: 360,
      height: 240,
    });
  });

  it("caps the scale on a large board and centres the circuit", () => {
    // #when
    const view = fitViewBox(
      { x: 0, y: 0, width: 72, height: 48 },
      { width: 1000, height: 500 },
    );

    // #then
    expect({ view, scale: 1000 / view.width }).toEqual({
      view: { x: -364, y: -176, width: 800, height: 400 },
      scale: FIT_MAX_SCALE,
    });
  });

  it("takes the board's aspect ratio between the scale limits", () => {
    // #given
    const bounds = { x: 0, y: 0, width: 600, height: 300 };
    const board = { width: 700, height: 600 };

    // #when
    const view = fitViewBox(bounds, board, FIT_LEGIBLE_SCALE);

    // #then
    expect({
      x: view.x,
      width: view.width,
      sameScale: board.width / view.width - board.height / view.height,
    }).toEqual({
      x: expect.closeTo(-48, 9),
      width: expect.closeTo(696, 9),
      sameScale: expect.closeTo(0, 9),
    });
  });

  it("keeps labels legible on a narrow board, inputs first", () => {
    // #given
    const bounds = { x: 0, y: 0, width: 588, height: 168 };
    const phone = { width: 311, height: 416 };

    // #when
    const view = fitViewBox(bounds, phone, FIT_LEGIBLE_SCALE);

    // #then
    expect({
      scale: phone.width / view.width,
      left: view.x,
      showsRightEdge: view.x + view.width >= bounds.width,
      centredVertically:
        view.y + view.height / 2 - (bounds.y + bounds.height / 2),
    }).toEqual({
      scale: expect.closeTo(FIT_LEGIBLE_SCALE, 9),
      left: -GRID,
      showsRightEdge: false,
      centredVertically: expect.closeTo(0, 9),
    });
  });

  it("shows the whole circuit on a narrow board when no minimum is asked", () => {
    // #given
    const bounds = { x: 0, y: 0, width: 588, height: 168 };

    // #when
    const view = fitViewBox(bounds, { width: 311, height: 416 });

    // #then
    expect({
      left: view.x <= bounds.x,
      right: view.x + view.width >= bounds.x + bounds.width,
    }).toEqual({ left: true, right: true });
  });
});

describe("zoomViewBox", () => {
  const view = { x: 0, y: 0, width: 400, height: 200 };
  const anchor = { x: 100, y: 50 };

  it("zooms around an anchor without moving it on screen", () => {
    // #when
    const zoomed = zoomViewBox(view, 2, anchor);

    // #then
    expect(zoomed).toEqual({ x: 50, y: 25, width: 200, height: 100 });
  });

  it("returns to the start after zooming back out around the same anchor", () => {
    // #when
    const back = zoomViewBox(zoomViewBox(view, 2, anchor), 0.5, anchor);

    // #then
    expect(back).toEqual(view);
  });

  it("clamps the zoom range and keeps the aspect ratio", () => {
    // #then
    expect([zoomViewBox(view, 1000), zoomViewBox(view, 0.0001)]).toEqual([
      { x: 140, y: 70, width: 120, height: 60 },
      { x: -2800, y: -1400, width: 6000, height: 3000 },
    ]);
  });
});

describe("panViewBox", () => {
  it("moves the view in world units", () => {
    // #then
    expect(
      panViewBox({ x: 10, y: 20, width: 100, height: 50 }, -10, 4),
    ).toEqual({
      x: 0,
      y: 24,
      width: 100,
      height: 50,
    });
  });
});

describe("offViewSide", () => {
  const view = { x: 0, y: 0, width: 100, height: 100 };

  it("is null for a part that shows, even in part", () => {
    expect(
      offViewSide({ x: 90, y: 10, width: 40, height: 20 }, view),
    ).toBeNull();
  });

  it("names the side a hidden part lies on", () => {
    // #given parts past each edge of the view
    const parts = [
      { x: 120, y: 10, width: 40, height: 20 },
      { x: -60, y: 10, width: 40, height: 20 },
      { x: 10, y: 130, width: 40, height: 20 },
      { x: 10, y: -40, width: 40, height: 20 },
    ];
    // #when each is placed against the view
    const sides = parts.map((part) => offViewSide(part, view));
    // #then each side is named
    expect(sides).toEqual(["right", "left", "below", "above"]);
  });
});

describe("offViewSentence", () => {
  it("names one hidden terminal and where it is", () => {
    expect(offViewSentence([{ label: "Gate", side: "right" }])).toBe(
      "Gate is off to the right.",
    );
  });

  it("groups hidden terminals by side", () => {
    expect(
      offViewSentence([
        { label: "Sensor A", side: "above" },
        { label: "Sensor B", side: "above" },
        { label: "Gate", side: "right" },
      ]),
    ).toBe(
      "Sensor A and Sensor B are above the view, and Gate is off to the right.",
    );
  });
});
