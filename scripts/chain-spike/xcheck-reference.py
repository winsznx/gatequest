"""Independent cross-check of chain-catalog.json against the TAP-02 Python reference implementation.

Usage (from the repo root):
    python3 -I scripts/chain-spike/xcheck-reference.py \
        internal/research/tap02-reference.py internal/research/chain-catalog.json

For every circuit whose netlist body is in the catalog, it rebuilds the circuit with the reference
decoder (resolving REF children from the same catalog), compares the flattened gateCount and nState
with circuitInfo, and recomputes every truth table the scanner produced, comparing it with both the
scanner's local evaluator and the chain's eval results. Reads local files only; no network.
"""
import importlib.util
import json
import sys


def load_reference(path):
    spec = importlib.util.spec_from_file_location("tap02_reference", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules["tap02_reference"] = module
    spec.loader.exec_module(module)
    return module


def main(ref_path, catalog_path):
    ref = load_reference(ref_path)
    with open(catalog_path) as f:
        catalog = json.load(f)
    index = {(c["cpu"].lower(), c["id"]): c for c in catalog["circuits"]}
    built = {}

    def resolve(cpu, cid):
        key = ("0x" + cpu.hex(), cid)
        if key in built:
            return built[key]
        rec = index.get(key)
        if rec is None or rec["netlist"] is None:
            return None
        circuit = ref.load(bytes.fromhex(rec["netlist"][2:]), rec["nIn"], rec["nOut"], resolve)
        built[key] = circuit
        return circuit

    flat_checked = flat_ok = unresolvable = tables = same_local = same_chain = 0
    diffs = []
    for rec in catalog["circuits"]:
        if rec["netlist"] is None:
            continue
        try:
            circuit = ref.load(bytes.fromhex(rec["netlist"][2:]), rec["nIn"], rec["nOut"], resolve)
        except ref.IllFormed:
            # A REF child whose body was not fetched (> 16 KB) resolves to None and lands here.
            unresolvable += 1
            continue
        flat_checked += 1
        flat_ok += circuit.n_gates == rec["gateCount"] and circuit.n_state == rec["nState"]
        if rec["truthTableLocal"] is None:
            continue
        rows = []
        for i in range(2 ** rec["nIn"]):
            _, outputs = ref.beat(circuit, [0] * circuit.n_state, [(i >> j) & 1 for j in range(rec["nIn"])])
            rows.append(ref.pack(outputs).hex())
        tables += 1
        same_local += rows == rec["truthTableLocal"]
        same_chain += rows == rec["truthTableChain"]
        if rows != rec["truthTableChain"]:
            diffs.append((rec["cpu"], rec["id"], rows, rec["truthTableChain"]))

    print(f"flattened gateCount/nState equal circuitInfo: {flat_ok}/{flat_checked} (rejected or missing a REF child body: {unresolvable})")
    print(f"truth tables equal to the scanner's local evaluator: {same_local}/{tables}")
    print(f"truth tables equal to chain eval: {same_chain}/{tables}")
    for d in diffs[:20]:
        print("DIFF", d)
    return 0 if same_chain == tables and same_local == tables and flat_ok == flat_checked else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2]))
