---
title: Contract recovery eligibility is checked before contract upsert
type: gotcha
scope: "src/tracer/handlers/wasm.ts"
confidence: 0.99
sources: [46]
updated: 2026-12-31
---
A wasm contract-info write is not proof of a new contract: migrations, admin changes, and chain upgrades can rewrite existing records.
`filterNewContractEvents` must run before `Contract.bulkCreate`; it accepts absent addresses or rows whose `instantiatedAtBlockHeight` equals the event height.
The same-height exception preserves recovery when an extractor or an earlier export attempt has already inserted the contract.
The upsert updates metadata only, preserving the stored first-seen height used by this check.
`ContractStateRecoveryQueue.addDelayed` uses `${address}:${detectedBlockHeight}` as its job ID to deduplicate same-height scheduling.
A lookup failure propagates before recovery scheduling or contract upsert (block creation has already occurred); enqueue failures instead are logged via `Promise.allSettled`.
Review changes to this ordering or predicate carefully: scheduling recovery for every metadata rewrite previously caused heap exhaustion after chain upgrades.
