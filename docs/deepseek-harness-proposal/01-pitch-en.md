# [RFC / Idea] Generic Lifecycle Hooks for Revocable, Multi-Instance Personal Agents on DeepSeek Harness

> - **Reading time:** ~2 minutes
> - **Source-Checked DSH Baseline:** [`deepseek-ai/deepseek-harness@9e7a095`](https://github.com/deepseek-ai/deepseek-harness/commit/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b)
> - **Stage-0a Local Contract Simulation (`node --test` + strict `tsc`; Stage-0b live DSH checkout integration in progress):** https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/spike
> - **Companion Detailed Technical RFC (EN):** https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-en.md
> - **Chinese Pitch / RFC:** [01-pitch-zh.md](https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/01-pitch-zh.md) · [02-rfc-architecture-zh.md](https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-zh.md)

---

## TL;DR

**DeepSeek Harness (`dsh`)** already models runtime composition cleanly via Cordis (`ctx.effect`), pre-publication agent setup (`AgentSetup` / `AgentSetupCommit` in [`packages/core/agent/src/index.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/agent/src/index.ts)), scope-filtered tool waterfalls (`tools/pre-execute` in [`packages/core/tools/src/events.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/tools/src/events.ts)), durable projections (`ctx.sessionProjections`), and typed host↔client RPC (`@deepseek-ai/dsh-api-gateway`).

We are exploring an **out-of-tree community plugin profile** (tentatively `dsh-personal-bundle`, using community packages `dsh-community-personal-*`) for **Revocable On-Demand Personal Agents**: disposable, mutually isolated task instances decoupled from a long-lived, user-sovereign personal Vault, with explicit three-bucket teardown adjudication.

Before wiring a live in-DSH checkout (Stage-0b, currently in progress), we exercised the runtime invariants in a [zero-dependency Stage-0a TypeScript contract-level simulation](https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/spike) modeled against `9e7a095` interfaces and identified **two concrete core-runtime limitations** that also affect coding, subagent, and enterprise workflows:

1. **No admission/tombstone guard before `resume()` / `createFromData(data, { mode: 'restore' })`** (alongside the single-shot `setFactory()` slot discussed in [Discussion `#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245)). A delayed webhook, schedule callback, or UI retry can inadvertently revive a permanently torn-down session.
2. **`agent/disposed` is fire-and-forget emit rather than an awaited pre-dispose finalizer boundary** ([`AgentRegistry.emitDisposed`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/agent/src/index.ts#L569-L581)). Plugins owning external sandboxes, remote MCP sessions, leases, or `dsh-schedule` jobs cannot participate in awaited, verified cleanup before `handle.dispose()` resolves.

Everything domain-specific (personal Vault, ABAC, sensitive compute pushdown, out-of-band Dashboard consent receipts separate from turn-bound `ctx.approval.request()`, three-bucket teardown UI) stays **100% outside `packages/core/*`**.

---

## 1. Motivating Scenario: Two Parallel Instances + Verifiable Teardown

Imagine a user asking: *"Help me find a quiet, bright apartment under 5,000 CNY within 5 km of my office—and organize this month's expense receipts."*

1. **Pre-Publication Isolated Derivation (works on `9e7a095` today)**: Using DSH's `CreateAgentOptions.setup(agentCtx, agent)` + `dsh-scope`, two isolated instances derive in parallel—**Housing A** (`gen=1`) and **Reimbursement B** (`gen=1`)—with allowlists and `tools/pre-execute` PEP interceptors bound *before* `agent/created` fires. Neither can touch the other's tools or data.
2. **Tiered Sovereign Data + Local Compute Pushdown (community Vault plugin)**: Reading ordinary `housing.basic_preferences` uses category pre-authorization; checking *"within 5 km of office"* evaluates `geo.distance_bucket` inside the local Vault service under an atomic single-use sensitive grant and returns only `{ within_5km: true, distance_bucket: "1-2km" }` (never exposing raw coordinates to the LLM, with per-user sliding-window anti-aggregation limits).
3. **Permanent Teardown & Three-Bucket Drain Report (out-of-band Dashboard RPC)**: Two weeks later, the user tears down Housing A from a Trust Dashboard connected over `@deepseek-ai/dsh-api-gateway` (using a dedicated consent receipt service rather than turn-bound `ctx.approval.request()`, which requires an open turn). The user adjudicates three buckets—*User Facts* (retain), *AI Inferences* (never silently promoted), *Ephemeral Cache* (purge). A CAS `generation + 1` bump immediately invalidates stale leases (design target: P95 ≤ 2 s; unbenchmarked), a persisted crash-recoverable Finalizer drains external resources and commits approved items idempotently by `drainPlanId`, and an immutable **`DESTROYED` tombstone** blocks future `resume()` / `restore` attempts. Reimbursement B stays completely untouched.

---

## 2. What Already Works in `9e7a095` vs. Minimal Generic Core Asks

| Layer | Status in DSH `9e7a095` | Proposed Core Ask (Domain-Agnostic Only) |
|---|---|---|
| **Pre-publication scoping & tool PEP** | **Works today** via `AgentSetup` + `agent.ctx` (`dsh-scope`) + `tools/pre-execute` | *(No core change required upfront)* |
| **Turn-bound vs. out-of-band consent** | `ctx.approval.request()` enforces `turnOpen` ([`user-approval/src/index.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/interaction/user-approval/src/index.ts#L243-L251)) | *(Keep `ctx.approval` untouched; handle out-of-band Dashboard consent in a community receipt plugin)* |
| **Seam 1 (Primary) · `dsh-agent` admission & multi-factory** | `setFactory()` is single-shot ([`#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245)); `resume()` / `createFromData(data, { mode: 'restore' })` lack pre-activation admission hooks | Additive optional `factoryName` / admission guard (`before-activate` / tombstone check) preserving existing `create(CreateAgentOptions)`, `resume(ResumeAgentOptions)`, and `createFromData(data, CreateAgentFromDataOptions)` signatures |
| **Seam 2 (Primary) · `dsh-agent` awaited disposal hook** | `agent/disposed` is fire-and-forget `emit` | Optional, opt-in awaited `agent/before-dispose` / `agent/dispose-finalize` hook carrying only generic `{ agent, reason?, metadata? }`—zero vault/teardown-ritual types in core |
| **Seams 3 & 4 (Deferred / Optional)** | `ToolExecution` & `ctx.sessionProjections` already cover most needs | Defer `ToolExecution` opaque tags and optimistic-locked projection commands until an in-DSH prototype proves existing `dsh-scope` + `SessionEventMap` + `sessionProjections` insufficient |

---

## 3. Concrete Next Steps (Out-of-Tree First)

1. **Stage-0a complete ([`spike/`](https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/spike))**: Zero-dependency local TypeScript contract-level simulation (`node --test` + strict `tsc --noEmit`, 12 tests passing) modeled against `9e7a095` interfaces—locally exercising dual-instance isolation via `AgentSetup`, mandatory `leaseGeneration` & anti-TOCTOU cancellation, concurrent single-use pushdown race defense, non-interfering schema-backed catalog privacy, delimiter-safe cross-user idempotency, `PAUSED`/`FAILED` preview-cancel fidelity & irreversible `DESTROYED`, concurrent & re-entrant single-flight reconciliation, cross-restart persisted `CLEANUP_PENDING` & external resource reclaim checks, sync/async anti-resurrection tombstone blocking, and `- insert:` `cordis.patch.yml` format.
2. **Stage-0b (in progress)**: Wire an out-of-tree plugin prototype directly against a real pinned `deepseek-harness` checkout to gather live integration evidence before requesting any upstream core changes.
3. **Upstream PRs (only if welcomed)**: Submit one small, standalone PR at a time starting with Seam 1 or Seam 2—never a monolithic bundle PR.

---

## 4. Three Focused Questions for Maintainers

1. **Lifecycle & Admission Hooks (`dsh-agent`)**: Would you be open to an opt-in pre-activation admission hook on `resume()` / `createFromData(data, { mode: 'restore' })` (and/or multi-factory routing aligned with [Discussion `#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245)), or do you prefer keeping instance-level lifecycle registries entirely above `dsh-agent`?
2. **Awaited Disposal Finalizers (`dsh-agent`)**: Is an optional awaited disposal hook (distinct from fire-and-forget `agent/disposed`) desirable so plugins owning external sandboxes, MCP connections, or `dsh-schedule` jobs can complete async teardown before `handle.dispose()` resolves?
3. **Structured Client State (`sessionProjections` + `dsh-api-gateway`)**: For interactive browser panels that mutate structured task state alongside model turns, is combining custom `SessionEventMap` events + `ctx.sessionProjections` + `@deepseek-ai/dsh-api-gateway` (`typert`) commands the intended canonical pattern?

👉 **Full Technical Specification (TypeScript interfaces, 5 composable community plugin domains, crash-recoverable state machine, hardened Vault/ABAC/pushdown, and validation gates):** https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-en.md
