# Stage-0a Contract-Level TypeScript Simulation (`revocable-personal-agent`)

This directory contains a **zero-runtime-dependency local contract-level simulation** modeled against the TypeScript interfaces of [`deepseek-ai/deepseek-harness@9e7a095`](https://github.com/deepseek-ai/deepseek-harness/commit/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b).

> **Integration status:** Stage-0a exercises the extended domain invariants locally against TypeScript contract models of `9e7a095` (`AgentSetup`, `tools/pre-execute`, `PreToolDecision.kind`, turn-bound `ctx.approval.request()`). For the **live out-of-tree Cordis plugin running against unmodified `deepseek-harness@a27af8b2` (`0.4.0-rc.1`)**, see [`../integration/dsh-stage0b/`](../integration/dsh-stage0b/README.md).

Its goal is local contract-level verification before wiring live DSH integration or requesting any upstream core changes:

1. **Model what can run out-of-tree on unmodified DSH (`9e7a095`)**:
   - Pre-publication `AgentSetup` (`setup(agentCtx, agent)` + `AgentSetupCommit`) binds per-instance tool allowlists and `tools/pre-execute` PEP interceptors *before* `agent/created` fires.
   - Dual concurrent instances (*Housing* vs. *Reimbursement*) stay isolated without touching `packages/core/*`.
2. **Exercise the runtime invariants of the proposed upper plugins locally**:
   - Mandatory trusted `leaseGeneration` (omitting it fails closed), atomic CAS `generation` revocation (`expectedGeneration` + `operationId`), and anti-TOCTOU pre-dispatch cancellation when revocation races between PEP approval and tool body execution.
   - Strict separation between DSH's turn-bound `ctx.approval.request()` and out-of-band Dashboard/teardown consent receipts.
   - Non-interfering schema-backed Vault menu-only discovery (preventing existence & mixed-sensitivity side-channels for ungranted and category-authorized agents), synchronous atomic single-use grant race defense, closed pushdown predicate (`geo.distance_bucket`), per-user sliding-window anti-aggregation budget, and delimiter-safe cross-user-isolated idempotent `commitAtTeardown(userId, drainPlanId)` with payload-mismatch conflict detection.
   - State-machine cancel fidelity (`PAUSED` / `FAILED` / `EMERGENCY_FROZEN` never revive to `ACTIVE`), strict irreversibility of terminal `DESTROYED`, and single-flight per-instance reconciliation preventing concurrent `reconcilePending()` races from clobbering sealed state.
   - True cross-restart crash recovery with disk-persisted Vault & Ledger, failed `dispose()` reconciliation failing closed across restarts until external resource reclaim confirms completion, and anti-resurrection tombstone guards across `resume()` and `createFromData(data, { mode: 'restore' })`.
   - Optimistic-locked `TaskState` outcomes (`committed | version_conflict | duplicate | revoked`).
   - Structural validation of [`cordis.patch.example.yml`](./cordis.patch.example.yml) against DSH's `- insert:` patch format.
3. **Pinpoint the exact narrow core friction motivating the RFC**:
   - `AgentRegistry.resume` / `createFromData(data, { mode: 'restore' })` currently have no admission/tombstone hook (`Seam 1`).
   - `agent/disposed` is fire-and-forget emit rather than an awaited pre-dispose finalizer boundary (`Seam 2`).

## Quickstart (Node 22.18+ / Node 24+)

Run the test suite with **zero npm installs required** on Node 22.18+ / 24+:

```bash
cd spike
node --test tests/spike.test.ts
```

Run strict TypeScript type-checking (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `erasableSyntaxOnly`):

```bash
cd spike
npm install
npm run typecheck
```
