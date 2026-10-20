import { getModule, MISSIONS, toModuleBinding } from "@gatequest/content";
import type { Circuit } from "@gatequest/logic";
import { describe, expect, it } from "vitest";
import {
  canStore,
  DRAFT_KEY_PREFIX,
  draftKey,
  EXPORT_FORMAT,
  exportFile,
  FREE_CIRCUIT_KEY,
  type KeyValueStore,
  loadDraft,
  type MissionDraftRules,
  normalizeMissionDraft,
  parseCircuit,
  parseFreeCircuit,
  readFreeCircuitRaw,
  saveDraft,
  storedDraftExists,
} from "./draft-storage";

function mission(id: string): (typeof MISSIONS)[number] {
  const found = MISSIONS.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`no mission ${id}`);
  return found;
}

class MemoryStore implements KeyValueStore {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
}

/** Storage that exists but refuses every call, like blocked site data. */
const REFUSING: KeyValueStore = {
  getItem: () => {
    throw new DOMException("blocked", "SecurityError");
  },
  setItem: () => {
    throw new DOMException("full", "QuotaExceededError");
  },
  removeItem: () => {
    throw new DOMException("blocked", "SecurityError");
  },
};

const PRESS_AND = toModuleBinding(getModule("and-gatesmith-1"));

function rulesFor(id: string): MissionDraftRules {
  const found = mission(id);
  return {
    starter: found.starter,
    nand: found.palette.nand,
    modules: found.palette.moduleKeys.map((key) =>
      toModuleBinding(getModule(key)),
    ),
  };
}

/** A mutable copy of a frozen mission board, as a stored draft would come back. */
function copy(circuit: Circuit): Circuit {
  return structuredClone(circuit);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

describe("drafts", () => {
  it("round-trips a mission draft through storage", () => {
    // #given
    const store = new MemoryStore();
    const solution = mission("diverter").solution;
    const rules = rulesFor("diverter");
    // #when
    const saved = saveDraft(store, "diverter", solution, false);
    const loaded = loadDraft(store, "diverter", (circuit) =>
      normalizeMissionDraft(circuit, rules),
    );
    // #then
    expect(saved).toBe(true);
    expect(store.values.has(`${DRAFT_KEY_PREFIX}diverter`)).toBe(true);
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    expect(loaded.circuit.nodes.map((node) => node.id)).toEqual(
      solution.nodes.map((node) => node.id),
    );
    expect(loaded.circuit.wires).toEqual(solution.wires);
  });

  it("removes the stored draft when the board is back to the starter", () => {
    // #given
    const store = new MemoryStore();
    saveDraft(store, "press", mission("press").solution, false);
    // #when
    saveDraft(store, "press", mission("press").starter, true);
    // #then
    expect(store.getItem(draftKey("press"))).toBeNull();
  });

  it("reports nothing stored", () => {
    // #when
    const loaded = loadDraft(new MemoryStore(), "press", () => null);
    // #then
    expect(loaded).toEqual({ status: "none" });
  });

  it("reports storage the browser refuses, for reads and writes", () => {
    expect(loadDraft(REFUSING, "press", () => null)).toEqual({
      status: "blocked",
    });
    expect(loadDraft(null, "press", () => null)).toEqual({
      status: "blocked",
    });
    expect(saveDraft(REFUSING, "press", mission("press").starter, false)).toBe(
      false,
    );
    expect(canStore(REFUSING)).toBe(false);
    expect(canStore(new MemoryStore())).toBe(true);
  });

  it("tells whether anything is stored for a mission, without reading it as a draft", () => {
    // #given
    const store = new MemoryStore();
    store.setItem(draftKey("press"), "{not json");
    // #when
    const found = [
      storedDraftExists(store, "press"),
      storedDraftExists(store, "diverter"),
      storedDraftExists(REFUSING, "press"),
      storedDraftExists(null, "press"),
    ];
    // #then
    expect(found).toEqual([true, false, false, false]);
  });

  it("refuses text that is not a GateQuest draft", () => {
    // #given
    const store = new MemoryStore();
    store.setItem(draftKey("press"), "{not json");
    store.setItem(draftKey("diverter"), JSON.stringify({ format: "other" }));
    // #when
    const garbled = loadDraft(store, "press", (circuit) => circuit);
    const foreign = loadDraft(store, "diverter", (circuit) => circuit);
    // #then
    expect(garbled).toEqual({ status: "unreadable" });
    expect(foreign).toEqual({ status: "unreadable" });
  });
});

describe("normalizeMissionDraft", () => {
  it("rebinds modules to the pinned registry so storage cannot change a truth table", () => {
    // #given a stored press draft whose module claims a different truth table
    const tampered = copy(mission("press").solution);
    for (const node of tampered.nodes) {
      if (node.kind === "MODULE") node.module.truthTable = [[1], [1], [1], [1]];
    }
    // #when
    const normalized = normalizeMissionDraft(tampered, rulesFor("press"));
    // #then
    const modules = normalized?.nodes.filter((node) => node.kind === "MODULE");
    expect(modules?.length).toBe(2);
    for (const node of modules ?? []) {
      if (node.kind === "MODULE") {
        expect(node.module.truthTable).toEqual(PRESS_AND.truthTable);
      }
    }
  });

  it("refuses parts the mission's tray does not hold", () => {
    // #given NAND gates in the press, whose tray only has the AND module
    const withNand = copy(mission("press").starter);
    withNand.nodes.push({
      id: "nand-1",
      kind: "NAND",
      position: { x: 0, y: 0 },
    });
    // #when
    const normalized = normalizeMissionDraft(withNand, rulesFor("press"));
    // #then
    expect(normalized).toBeNull();
  });

  it("refuses a draft that lost one of the machine's terminals", () => {
    // #given
    const missing = copy(mission("loading-gate").starter);
    missing.nodes = missing.nodes.filter((node) => node.id !== "out-0");
    // #when
    const normalized = normalizeMissionDraft(missing, rulesFor("loading-gate"));
    // #then
    expect(normalized).toBeNull();
  });

  it("restores the mission's terminal labels but keeps where the learner put them", () => {
    // #given
    const relabelled = copy(mission("loading-gate").starter);
    const [first] = relabelled.nodes;
    if (first?.kind !== "INPUT") throw new Error("expected an input first");
    first.label = "Renamed";
    first.position = { x: 24, y: 36 };
    // #when
    const normalized = normalizeMissionDraft(
      relabelled,
      rulesFor("loading-gate"),
    );
    // #then
    const restored = normalized?.nodes[0];
    expect(restored?.kind === "INPUT" && restored.label).toBe("Sensor A");
    expect(restored?.position).toEqual({ x: 24, y: 36 });
  });
});

describe("parseCircuit", () => {
  it("accepts every mission board", () => {
    for (const candidate of MISSIONS) {
      expect(parseCircuit(copy(candidate.solution))).toEqual(
        copy(candidate.solution),
      );
    }
  });

  it("refuses duplicate ids, unknown kinds and broken positions", () => {
    // #given
    const solution = copy(mission("loading-gate").solution);
    const duplicate = {
      ...solution,
      nodes: [...solution.nodes, solution.nodes[0]],
    };
    const unknownKind = {
      ...solution,
      nodes: [{ id: "x", kind: "LATCH", position: { x: 0, y: 0 } }],
    };
    const brokenPosition = {
      ...solution,
      nodes: [{ id: "x", kind: "NAND", position: { x: "1", y: 0 } }],
    };
    // #then
    expect(parseCircuit(duplicate)).toBeNull();
    expect(parseCircuit(unknownKind)).toBeNull();
    expect(parseCircuit(brokenPosition)).toBeNull();
    expect(parseCircuit({ ...solution, schemaVersion: 2 })).toBeNull();
    expect(parseCircuit(null)).toBeNull();
  });

  it("refuses a module whose truth table does not fit its pins", () => {
    // #given
    const press = copy(mission("press").solution);
    for (const node of press.nodes) {
      if (node.kind === "MODULE") node.module.truthTable = [[0], [1]];
    }
    // #then
    expect(parseCircuit(press)).toBeNull();
  });
});

describe("parseFreeCircuit", () => {
  const origin = {
    kind: "cv-import",
    fileName: "gates.cv",
    scopeName: "Main",
  } as const;

  it("reads the importer's hand-off", () => {
    // #given
    const circuit = copy(mission("diverter").solution);
    const store = new MemoryStore();
    store.setItem(FREE_CIRCUIT_KEY, JSON.stringify({ circuit, origin }));
    // #when
    const loaded = parseFreeCircuit(readFreeCircuitRaw(store));
    // #then
    expect(loaded).toEqual({ status: "loaded", free: { circuit, origin } });
  });

  it("reports nothing stored, and storage that refuses reads, as nothing", () => {
    expect(parseFreeCircuit(readFreeCircuitRaw(new MemoryStore()))).toEqual({
      status: "none",
    });
    expect(parseFreeCircuit(readFreeCircuitRaw(REFUSING))).toEqual({
      status: "none",
    });
  });

  it("refuses circuits the importer never writes", () => {
    // #given a module circuit and one with no outputs
    const withModule = copy(mission("press").solution);
    const noOutputs = copy(mission("diverter").starter);
    noOutputs.nodes = noOutputs.nodes.filter((node) => node.kind !== "OUTPUT");
    // #then
    expect(
      parseFreeCircuit(JSON.stringify({ circuit: withModule, origin })),
    ).toEqual({ status: "unreadable" });
    expect(
      parseFreeCircuit(JSON.stringify({ circuit: noOutputs, origin })),
    ).toEqual({ status: "unreadable" });
    expect(
      parseFreeCircuit(
        JSON.stringify({ circuit: noOutputs, origin: { kind: "upload" } }),
      ),
    ).toEqual({ status: "unreadable" });
    expect(parseFreeCircuit("{")).toEqual({ status: "unreadable" });
  });
});

describe("exportFile", () => {
  it("labels the file as GateQuest JSON, not CircuitVerse", () => {
    // #given
    const circuit = mission("loading-gate").solution;
    // #when
    const file = exportFile(
      "Loading gate",
      circuit,
      new Date("2026-10-19T12:00:00Z"),
    );
    const parsed: unknown = JSON.parse(file.contents);
    // #then
    expect(file.fileName).toBe("gatequest-loading-gate.json");
    if (!isRecord(parsed)) throw new Error("the export is not a JSON object");
    expect(parsed.format).toBe(EXPORT_FORMAT);
    expect(parsed.about).toContain("not a CircuitVerse .cv file");
    expect(parsed.exportedAt).toBe("2026-10-19T12:00:00.000Z");
    expect(parseCircuit(parsed.circuit)).toEqual(copy(circuit));
  });
});
