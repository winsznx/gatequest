import type { GateType } from "./elements";
import {
  isJsonArray,
  isJsonObject,
  type JsonObject,
  type JsonValue,
} from "./json";
import { parseCvFile } from "./legacy";
import type { CvProject } from "./report";

/**
 * Builds small legacy projects for tests, in the shape CircuitVerse's backUp() writes:
 * pins are allNodes entries of type 0 (reads) or 1 (drives), wired pin to pin with
 * symmetric connections. input() and gate() return the node index of the driving pin.
 */
export interface TestScope {
  input(
    label: string,
    options?: { bitWidth?: JsonValue; state?: JsonValue },
  ): number;
  gate(
    type: GateType,
    sources: readonly (number | null)[],
    options?: { label?: string; inputSize?: JsonValue; bitWidth?: JsonValue },
  ): number;
  output(
    label: string,
    source: number | null,
    options?: { bitWidth?: JsonValue },
  ): void;
  /** The input pin nodes of the gate whose output pin is `gateOutput`. */
  inputPins(gateOutput: number): number[];
  /** A wire bend (type 2 node) joined to the given nodes. */
  junction(...linked: number[]): number;
  /** A type 0 pin node no element claims, joined to the given nodes. */
  strayPin(...linked: number[]): number;
  connect(a: number, b: number): void;
  /** Adds a record under any type key, for elements the builder doesn't model. */
  record(type: string, record: JsonObject): void;
  nodeCount(): number;
  build(): JsonObject;
}

interface TestNode {
  type: number;
  bitWidth: JsonValue;
  /** Offset from the owning element for a pin, canvas position for any other node. */
  x: number;
  y: number;
  connections: number[];
}

export function testScope(
  options: { id?: number; name?: string } = {},
): TestScope {
  const nodes: TestNode[] = [];
  const groups = new Map<string, JsonObject[]>();
  const gatePins = new Map<number, number[]>();
  const add = (type: string, record: JsonObject): void => {
    groups.set(type, [...(groups.get(type) ?? []), record]);
  };
  const placed = { Input: 0, Output: 0, gate: 0, loose: 0 };
  /**
   * Every element gets its own row and column, so no two pins share a point and no saved
   * wire runs straight through another element's pin, which CircuitVerse's editor would join.
   */
  const place = (type: string): { x: number; y: number } => {
    if (type === "Input") {
      const k = placed.Input++;
      return { x: -20 * k, y: 60 * k };
    }
    if (type === "Output") {
      const k = placed.Output++;
      return { x: 600 + 20 * k, y: 60 * k };
    }
    const k = placed.gate++;
    return { x: 200 + 40 * k, y: 60 * k };
  };
  const node = (
    type: number,
    at: { x: number; y: number },
    bitWidth: JsonValue = 1,
  ): number => {
    nodes.push({ type, bitWidth, ...at, connections: [] });
    return nodes.length - 1;
  };
  /** Wire bends and stray pins sit apart from every element and from each other. */
  const loose = (): { x: number; y: number } => {
    const k = placed.loose++;
    return { x: 3001 + 7 * k, y: 3003 + 11 * k };
  };
  const connect = (a: number, b: number): void => {
    nodes[a]?.connections.push(b);
    nodes[b]?.connections.push(a);
  };
  const feed = (source: number | null, pin: number): void => {
    if (source !== null) connect(source, pin);
  };
  const linkedNode = (type: number, linked: readonly number[]): number => {
    const created = node(type, loose());
    for (const other of linked) connect(created, other);
    return created;
  };

  return {
    input(label, { bitWidth = 1, state = 0 } = {}) {
      const out = node(1, { x: 10, y: 0 }, bitWidth);
      add("Input", {
        ...place("Input"),
        objectType: "Input",
        label,
        direction: "RIGHT",
        labelDirection: "LEFT",
        propagationDelay: 0,
        customData: {
          nodes: { output1: out },
          values: { state },
          constructorParamaters: [
            "RIGHT",
            bitWidth,
            { x: 0, y: 20, id: label },
          ],
        },
      });
      return out;
    },
    gate(type, sources, { label = type, inputSize, bitWidth = 1 } = {}) {
      const pins = sources.map((source, k) => {
        // CircuitVerse spaces gate inputs 20 units apart on the left edge (AndGate.js).
        const y =
          sources.length === 1 ? 0 : -10 * (sources.length - 1) + 20 * k;
        const pin = node(0, { x: -10, y }, bitWidth);
        feed(source, pin);
        return pin;
      });
      const out = node(1, { x: 20, y: 0 }, bitWidth);
      gatePins.set(out, pins);
      add(type, {
        ...place(type),
        objectType: type,
        label,
        direction: "RIGHT",
        labelDirection: "LEFT",
        propagationDelay: 10,
        customData:
          type === "NotGate"
            ? {
                constructorParamaters: ["RIGHT", bitWidth],
                nodes: { output1: out, inp1: pins[0] ?? -1 },
              }
            : {
                constructorParamaters: [
                  "RIGHT",
                  inputSize ?? sources.length,
                  bitWidth,
                ],
                nodes: { inp: pins, output1: out },
              },
      });
      return out;
    },
    output(label, source, { bitWidth = 1 } = {}) {
      const pin = node(0, { x: -10, y: 0 }, bitWidth);
      feed(source, pin);
      add("Output", {
        ...place("Output"),
        objectType: "Output",
        label,
        direction: "LEFT",
        labelDirection: "RIGHT",
        propagationDelay: 0,
        customData: {
          nodes: { inp1: pin },
          constructorParamaters: [
            "LEFT",
            bitWidth,
            { x: 100, y: 20, id: label },
          ],
        },
      });
    },
    inputPins: (gateOutput) => [...(gatePins.get(gateOutput) ?? [])],
    junction: (...linked) => linkedNode(2, linked),
    strayPin: (...linked) => linkedNode(0, linked),
    connect,
    record: add,
    nodeCount: () => nodes.length,
    build() {
      return {
        layout: {
          width: 100,
          height: 40,
          title_x: 50,
          title_y: 13,
          titleEnabled: true,
        },
        verilogMetadata: {
          isVerilogCircuit: false,
          isMainCircuit: false,
          code: "// Write Some Verilog Code Here!",
          subCircuitScopeIds: [],
        },
        allNodes: nodes.map((entry) => ({
          x: entry.x,
          y: entry.y,
          type: entry.type,
          bitWidth: entry.bitWidth,
          label: "",
          connections: [...entry.connections],
        })),
        id: options.id ?? 1,
        name: options.name ?? "Main",
        ...Object.fromEntries(groups),
        restrictedCircuitElementsUsed: [],
        nodes: nodes.flatMap((entry, index) =>
          entry.type === 2 ? [index] : [],
        ),
      };
    },
  };
}

/** A legacy project with the seven top-level keys CircuitVerse's Export writes. */
export function testProject(scopes: readonly JsonObject[]): JsonObject {
  const [first] = scopes;
  return {
    name: "Test project",
    timePeriod: 500,
    clockEnabled: true,
    projectId: "AAAAAAAAAAAAAAAAAAAA",
    focussedCircuit: first?.id ?? null,
    orderedTabs: scopes.map((scope) => String(scope.id)),
    scopes: [...scopes],
  };
}

/** Parses a document the way a dropped file is parsed; throws if it is refused. */
export function projectOf(document: JsonValue): CvProject {
  const parsed = parseCvFile(JSON.stringify(document));
  if (!parsed.ok) throw new Error(`${parsed.code}: ${parsed.message}`);
  return parsed.project;
}

/** Every number in the document rewritten as a numeric string, as CircuitVerse's properties panel does to some fields. */
export function stringifyNumbers(value: JsonValue): JsonValue {
  if (typeof value === "number") return String(value);
  if (isJsonArray(value)) return value.map(stringifyNumbers);
  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        stringifyNumbers(entry),
      ]),
    );
  }
  return value;
}

/**
 * stringifyNumbers for everything but node types. CircuitVerse compares those with ===, so a
 * file it can run always saves them as numbers.
 */
export function stringifyNumbersButNodeTypes(document: JsonValue): JsonValue {
  const rewritten = stringifyNumbers(document);
  const scopes = isJsonObject(rewritten) ? rewritten.scopes : undefined;
  for (const scope of isJsonArray(scopes) ? scopes : []) {
    const nodes = isJsonObject(scope) ? scope.allNodes : undefined;
    for (const node of isJsonArray(nodes) ? nodes : []) {
      if (isJsonObject(node)) node.type = Number(node.type);
    }
  }
  return rewritten;
}

export function omit(object: JsonObject, keys: readonly string[]): JsonObject {
  return Object.fromEntries(
    Object.entries(object).filter(([key]) => !keys.includes(key)),
  );
}

/** A record of a built scope, for tests that bend it into a quirk. */
export function recordOf(
  scope: JsonObject,
  type: string,
  index: number,
): JsonObject {
  const records = scope[type];
  const record = isJsonArray(records) ? records[index] : undefined;
  if (!isJsonObject(record)) throw new Error(`no ${type}[${index}]`);
  return record;
}

/** `customData.nodes` of a record. */
export function pinMap(record: JsonObject): JsonObject {
  const customData = record.customData;
  const nodes = isJsonObject(customData) ? customData.nodes : undefined;
  if (!isJsonObject(nodes)) throw new Error("record has no customData.nodes");
  return nodes;
}

export function nodeAt(scope: JsonObject, index: number): JsonObject {
  const nodes = scope.allNodes;
  const node = isJsonArray(nodes) ? nodes[index] : undefined;
  if (!isJsonObject(node)) throw new Error(`no allNodes[${index}]`);
  return node;
}
