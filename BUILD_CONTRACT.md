# Build contract

Rules every change to GateQuest follows. They exist because the product's value depends on users trusting which results came from their browser and which came from X Layer.

1. A locally simulated circuit is labelled local. A reference `eval` is called a reference. A parent circuit is called composed on chain only after we have read its netlist back and evaluated it on X Layer.
2. The product serves a beginner before it explains the sponsor technology: outcome first, mechanism second, architecture third.
3. Evidence can overturn the PRD. When it does, record the URL, date and the code or test that showed it.
4. The Boolean oracle, the TapeOut adapter and the scene narration stay independent of each other, so one buggy implementation cannot validate itself.
5. No successful outputs, transactions, learning metrics, latencies or user counts are hardcoded into anything presented as proof.
6. Failed runs, corrections and mismatches are archived in `evidence/`. A chain failure never falls back silently to a local result shown as onchain.
7. Every onchain write is explicit, signed by the user's own wallet, and quoted with live fees first. No private keys, seed phrases or learner personal data are collected or stored.
8. The live chain slice ships before long documentation. Product and UX stay ahead of formal proof work.
9. Sponsor calls are measured (at least three acknowledge, visible and complete timings per path) and waiting states are tuned to those numbers.
10. Commits are small and traceable. A valid version is submitted early, then frozen; every public claim is re-checked against the final build.
