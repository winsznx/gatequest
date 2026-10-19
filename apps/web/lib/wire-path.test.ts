import type { Circuit, Point } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import { GRID } from "./editor-geometry";
import {
  circuitWireRequests,
  isForward,
  routeWire,
  routeWires,
  segmentBoxes,
  simplifyPath,
  toPathData,
  trunkJunctions,
  type WireRequest,
} from "./wire-path";

function isOrthogonal(points: readonly Point[]): boolean {
  return points.every((point, i) => {
    const next = points[i + 1];
    return next === undefined || point.x === next.x || point.y === next.y;
  });
}

/** Deterministic xorshift so the property test is repeatable. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

describe("simplifyPath", () => {
  it("drops repeated points and the middle of straight runs", () => {
    // #given
    const raw = [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 12, y: 0 },
      { x: 24, y: 0 },
      { x: 24, y: 24 },
      { x: 24, y: 48 },
    ];

    // #then
    expect(simplifyPath(raw)).toEqual([
      { x: 0, y: 0 },
      { x: 24, y: 0 },
      { x: 24, y: 48 },
    ]);
  });
});

describe("routeWire", () => {
  it("draws a straight line between level pins", () => {
    // #then
    expect(routeWire({ x: 0, y: 24 }, { x: 96, y: 24 })).toEqual([
      { x: 0, y: 24 },
      { x: 96, y: 24 },
    ]);
  });

  it("bends through a vertical trunk on the grid midway between the pins", () => {
    // #when
    const points = routeWire({ x: 132, y: 24 }, { x: 180, y: 156 });

    // #then
    expect(points).toEqual([
      { x: 132, y: 24 },
      { x: 156, y: 24 },
      { x: 156, y: 156 },
      { x: 180, y: 156 },
    ]);
  });

  it("detours around both parts when the target sits behind the source", () => {
    // #given
    const fromBox = { x: 228, y: 0, width: 72, height: 72 };
    const toBox = { x: 120, y: 24, width: 72, height: 72 };

    // #when
    const points = routeWire(
      { x: 300, y: 24 },
      { x: 120, y: 60 },
      fromBox,
      toBox,
    );

    // #then
    expect(points).toEqual([
      { x: 300, y: 24 },
      { x: 312, y: 24 },
      { x: 312, y: -12 },
      { x: 108, y: -12 },
      { x: 108, y: 60 },
      { x: 120, y: 60 },
    ]);
  });

  it("runs a backward wire through the gap between parts when there is room", () => {
    // #given
    const fromBox = { x: 228, y: 0, width: 72, height: 72 };
    const toBox = { x: 120, y: 144, width: 72, height: 72 };

    // #when
    const points = routeWire(
      { x: 300, y: 24 },
      { x: 120, y: 156 },
      fromBox,
      toBox,
    );

    // #then
    expect(points[2]).toEqual({ x: 312, y: 108 });
  });

  it("keeps every route orthogonal and anchored to its pins", () => {
    // #given
    const random = seeded(7);
    const grid = (): number => Math.round(random() * 60 - 30) * GRID;
    const failures: string[] = [];

    // #when
    for (let i = 0; i < 500; i++) {
      const from = { x: grid(), y: grid() };
      const to = { x: grid(), y: grid() };
      const points = routeWire(from, to);
      const anchored =
        points[0]?.x === from.x &&
        points[0]?.y === from.y &&
        points.at(-1)?.x === to.x &&
        points.at(-1)?.y === to.y;
      const short = !isForward(from, to) || points.length <= 4;
      if (!anchored || !short || !isOrthogonal(points)) {
        failures.push(JSON.stringify({ from, to, points }));
      }
    }

    // #then
    expect(failures).toEqual([]);
  });
});

describe("routeWires", () => {
  const fanOut: WireRequest[] = [
    {
      id: "w3",
      net: "nand-1:out",
      from: { x: 252, y: 24 },
      to: { x: 300, y: 12 },
    },
    {
      id: "w4",
      net: "nand-1:out",
      from: { x: 252, y: 24 },
      to: { x: 300, y: 36 },
    },
  ];

  it("routes a fan-out through one shared trunk", () => {
    // #when
    const { paths } = routeWires(fanOut);

    // #then
    expect([paths.w3?.[1]?.x, paths.w4?.[1]?.x]).toEqual([276, 276]);
  });

  it("dots the point where a fan-out branches", () => {
    // #when
    const { junctions } = routeWires(fanOut);

    // #then
    expect(junctions).toEqual([
      { net: "nand-1:out", point: { x: 276, y: 24 } },
    ]);
  });

  it("draws no junction for a single wire", () => {
    // #then
    expect(routeWires(fanOut.slice(0, 1)).junctions).toEqual([]);
  });

  it("moves trunks of different nets onto separate lanes so they never overlap", () => {
    // #given
    const crossing: WireRequest[] = [
      {
        id: "a-to-b",
        net: "sensorA:out",
        from: { x: 132, y: 24 },
        to: { x: 228, y: 36 },
      },
      {
        id: "b-to-a",
        net: "sensorB:out",
        from: { x: 132, y: 144 },
        to: { x: 228, y: 12 },
      },
    ];

    // #when
    const { paths, junctions } = routeWires(crossing);

    // #then
    expect({
      lanes: [paths["a-to-b"]?.[1]?.x, paths["b-to-a"]?.[1]?.x],
      junctions,
    }).toEqual({ lanes: [180, 192], junctions: [] });
  });

  it("detours wires whose target is behind the source", () => {
    // #when
    const { paths } = routeWires([
      {
        id: "back",
        net: "nand-2:out",
        from: { x: 372, y: 24 },
        to: { x: 180, y: 12 },
      },
    ]);

    // #then
    expect(paths.back).toHaveLength(6);
  });
});

describe("trunkJunctions", () => {
  it("marks a T where the source enters the middle of a trunk", () => {
    // #then
    expect(trunkJunctions(60, 24, [0, 48])).toEqual([{ x: 60, y: 24 }]);
  });

  it("marks taps in the middle of a trunk but not its corners", () => {
    // #then
    expect(trunkJunctions(60, 0, [24, 48])).toEqual([{ x: 60, y: 24 }]);
  });
});

describe("toPathData", () => {
  it("writes an SVG path", () => {
    // #given
    const points = [
      { x: 0, y: 0 },
      { x: 12, y: 0 },
      { x: 12, y: 24 },
    ];

    // #then
    expect(toPathData(points)).toBe("M0 0 L12 0 L12 24");
  });
});

describe("segmentBoxes", () => {
  it("wraps each segment in a 1px margin", () => {
    // #when
    const boxes = segmentBoxes([
      { x: 0, y: 24 },
      { x: 36, y: 24 },
      { x: 36, y: 0 },
    ]);

    // #then
    expect(boxes).toEqual([
      { x: -1, y: 23, width: 38, height: 2 },
      { x: 35, y: -1, width: 2, height: 26 },
    ]);
  });
});

describe("circuitWireRequests", () => {
  const board: Circuit = {
    schemaVersion: 1,
    id: "board",
    name: "Board",
    nodes: [
      {
        id: "sensorA",
        kind: "INPUT",
        name: "sensorA",
        label: "Sensor A",
        index: 0,
        position: { x: 0, y: 0 },
      },
      { id: "nand-1", kind: "NAND", position: { x: 180, y: 0 } },
    ],
    wires: [
      {
        id: "wire-1",
        from: { node: "sensorA", pin: "out" },
        to: { node: "nand-1", pin: "a" },
      },
      {
        id: "dangling",
        from: { node: "gone", pin: "out" },
        to: { node: "nand-1", pin: "b" },
      },
    ],
  };

  it("anchors each wire to its pins and skips wires whose part is missing", () => {
    // #when
    const requests = circuitWireRequests(board);

    // #then
    expect(
      requests.map(({ id, net, from, to }) => ({ id, net, from, to })),
    ).toEqual([
      {
        id: "wire-1",
        net: "sensorA:out",
        from: { x: 132, y: 24 },
        to: { x: 180, y: 12 },
      },
    ]);
  });

  it("draws a part being dragged at its live position", () => {
    // #when
    const [request] = circuitWireRequests(board, (node) =>
      node.id === "nand-1" ? { x: 240, y: 48 } : node.position,
    );

    // #then
    expect(request?.to).toEqual({ x: 240, y: 60 });
  });
});
