import { describe, expect, it } from "vitest";
import { detectLayout } from "./detect";
import {
  FULL_ADDER_SCOPE,
  fixtureBytes,
  fixtureText,
  GATES_SCOPE,
  HALF_ADDER_SCOPE,
} from "./fixtures/load";
import { MAX_FILE_BYTES, parseCvFile } from "./legacy";

/** The top of a Canonical v1 document, as the Vue v1 Export dialog writes it. */
const CANONICAL_V1 = JSON.stringify(
  {
    formatVersion: "v1",
    canonicalHash: "0".repeat(64),
    projectMetadata: {
      name: "Untitled",
      timePeriod: 500,
      clockEnabled: true,
      focussedCircuit: "1",
      orderedTabs: ["1"],
    },
    circuits: {
      "1": {
        canonicalHash: "0".repeat(64),
        projectMetadata: { name: "Main", restrictedElementsUsed: [] },
        netlist: { components: [], nets: [] },
        verilogMetadata: {
          isVerilogCircuit: false,
          isMainCircuit: false,
          code: "",
          subCircuitScopeIds: [],
        },
      },
    },
  },
  null,
  2,
);

describe("detectLayout", () => {
  it("recognises the legacy saved-project layout by its scopes list", () => {
    // #given CircuitVerse's gates fixture
    const text = fixtureText("gates-circuitdata.json");
    // #when its layout is detected
    const layout = detectLayout(text);
    // #then it is legacy
    expect(layout).toBe("legacy");
  });

  it("recognises Canonical v1 by formatVersion and a circuits object", () => {
    // #given a Canonical v1 document
    // #when its layout is detected
    const layout = detectLayout(CANONICAL_V1);
    // #then it is canonical-v1
    expect(layout).toBe("canonical-v1");
  });

  it("does not call a document canonical when circuits is missing", () => {
    // #given formatVersion "v1" next to a legacy scopes list
    const text = JSON.stringify({ formatVersion: "v1", scopes: [] });
    // #when its layout is detected
    const layout = detectLayout(text);
    // #then the scopes list decides
    expect(layout).toBe("legacy");
  });

  it("calls JSON without either marker unknown", () => {
    // #given a JSON object that is not a CircuitVerse project
    const text = JSON.stringify({ subcircuits: {}, devices: {} });
    // #when its layout is detected
    const layout = detectLayout(text);
    // #then it is unknown
    expect(layout).toBe("unknown");
  });

  it("calls text that isn't JSON unknown", () => {
    // #given the bytes an old Vue v0 export could produce
    // #when its layout is detected
    const layout = detectLayout("[object Object]");
    // #then it is unknown
    expect(layout).toBe("unknown");
  });
});

describe("parseCvFile", () => {
  it("refuses text that isn't JSON", () => {
    // #given a file that is not JSON
    // #when it is parsed
    const result = parseCvFile("[object Object]");
    // #then it is refused as NOT_JSON
    expect(result.ok ? null : [result.layout, result.code]).toEqual([
      "unknown",
      "NOT_JSON",
    ]);
  });

  it("refuses Canonical v1 with a message that says how to get a classic file", () => {
    // #given a Canonical v1 export
    // #when it is parsed
    const result = parseCvFile(CANONICAL_V1);
    // #then the layout is named and the next step is explained
    expect(result).toEqual({
      ok: false,
      layout: "canonical-v1",
      code: "CANONICAL_NOT_SUPPORTED",
      message:
        'This .cv file uses CircuitVerse\'s Canonical v1 layout ("formatVersion": "v1"), which only the Vue v1 simulator\'s Export dialog writes. GateQuest reads the classic saved-project layout for now. Export the project from the classic CircuitVerse simulator to get a classic .cv file.',
    });
  });

  it("reads the compact .cv bytes the CircuitVerse editor exports", () => {
    // #given the gates fixture as compact JSON.stringify bytes
    const bytes = fixtureBytes("gates-circuitdata.cv");
    // #when they are parsed
    const result = parseCvFile(bytes);
    // #then the one scope is found by its id
    expect(
      result.ok ? result.project.scopes.map((scope) => scope.id) : [],
    ).toEqual([GATES_SCOPE]);
  });

  it("keeps scope ids as strings while files store them as numbers", () => {
    // #given the subCircuit fixture, whose ids are JSON numbers and tabs strings
    const text = fixtureText("subCircuit-circuitdata.json");
    // #when it is parsed
    const result = parseCvFile(text);
    // #then ids, names and the focused tab are readable
    expect(
      result.ok
        ? {
            scopes: result.project.scopes.map(
              (scope) => `${scope.id}:${scope.name}`,
            ),
            focussed: result.project.focussedCircuit,
          }
        : null,
    ).toEqual({
      scopes: [`${HALF_ADDER_SCOPE}:Half-adder`, `${FULL_ADDER_SCOPE}:Main`],
      focussed: FULL_ADDER_SCOPE,
    });
  });

  it("refuses bytes that aren't UTF-8 text", () => {
    // #given bytes that are not valid UTF-8
    const bytes = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
    // #when they are parsed
    const result = parseCvFile(bytes);
    // #then they are refused as NOT_TEXT
    expect(result.ok ? null : result.code).toBe("NOT_TEXT");
  });

  it("tolerates a byte order mark an editor added", () => {
    // #given the gates fixture saved with a UTF-8 byte order mark
    const text = `﻿${fixtureText("gates-circuitdata.json")}`;
    // #when it is parsed
    const result = parseCvFile(text);
    // #then it reads like the original
    expect(result.ok).toBe(true);
  });

  it("refuses a project whose scopes list is empty", () => {
    // #given a legacy project without circuits
    // #when it is parsed
    const result = parseCvFile(JSON.stringify({ name: "Empty", scopes: [] }));
    // #then it is refused as INVALID_PROJECT
    expect(result.ok ? null : [result.layout, result.code]).toEqual([
      "legacy",
      "INVALID_PROJECT",
    ]);
  });

  it("refuses a scope entry that isn't an object", () => {
    // #given a scopes list holding a number
    // #when it is parsed
    const result = parseCvFile(JSON.stringify({ scopes: [42] }));
    // #then it is refused as INVALID_PROJECT
    expect(result.ok ? null : result.code).toBe("INVALID_PROJECT");
  });

  it("refuses JSON that isn't a CircuitVerse project", () => {
    // #given a JSON array
    // #when it is parsed
    const result = parseCvFile("[1, 2, 3]");
    // #then it is refused as UNKNOWN_LAYOUT
    expect(result.ok ? null : [result.layout, result.code]).toEqual([
      "unknown",
      "UNKNOWN_LAYOUT",
    ]);
  });

  it("refuses a file larger than the reader accepts", () => {
    // #given text one byte over the limit
    const text = " ".repeat(MAX_FILE_BYTES + 1);
    // #when it is parsed
    const result = parseCvFile(text);
    // #then it is refused before parsing
    expect(result.ok ? null : result.code).toBe("FILE_TOO_LARGE");
  });

  it("measures text in UTF-8 bytes, so text and bytes of one file get one verdict", () => {
    // #given text with fewer characters than the limit but more UTF-8 bytes (3 per character)
    const text = "中".repeat(Math.floor(MAX_FILE_BYTES / 3) + 1);
    const bytes = new TextEncoder().encode(text);
    // #when it is parsed as text and as bytes
    const verdicts = [parseCvFile(text), parseCvFile(bytes)].map((result) =>
      result.ok ? "read" : `${result.code}: ${result.message}`,
    );
    // #then both are refused with the same size
    expect(verdicts).toEqual([
      "FILE_TOO_LARGE: This file is 32.0 MB. The importer reads files up to 32 MB, and CircuitVerse projects are usually far smaller.",
      "FILE_TOO_LARGE: This file is 32.0 MB. The importer reads files up to 32 MB, and CircuitVerse projects are usually far smaller.",
    ]);
  });
});
