# RFC: Revocable On-Demand Personal Agent Architecture on DeepSeek Harness (`dsh-personal-bundle`)

> [!NOTE]
> This background design was written against `9e7a095`. Stage-0b is complete on unmodified `deepseek-harness@a27af8b2` (`0.4.0-rc.1`), with 10 passing Vitest tests (7 core integration + 3 hardening).
> See the [English pitch](./01-pitch-en.md), [Chinese pitch](./01-pitch-zh.md) and [out-of-tree integration](../../integration/dsh-stage0b/README.md) for current findings.
> Where the two baselines differ, use `a27af8b2`. It provides `WorkspaceRegistry.deleteSession()` and removes `createFromData(..., { mode: 'restore' })`.

> - **Status:** Draft Architecture Proposal / Community RFC (paired with executable [`spike/`](../../spike/README.md))
> - **Date:** 2026-12-23
> - **Verified Upstream Baseline:** [`deepseek-ai/deepseek-harness@9e7a095`](https://github.com/deepseek-ai/deepseek-harness/commit/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b)
> - **Companion Executive Pitch:** [01-pitch-en.md](./01-pitch-en.md)
> - **Chinese Technical Specification:** [02-rfc-architecture-zh.md](./02-rfc-architecture-zh.md)
> - **Origin Architecture Baseline:** [02-feasibility-and-architecture.md](../02-feasibility-and-architecture.md)
> - **Target Runtime:** `deepseek-ai/deepseek-harness` (`@deepseek-ai/dsh-*` & `@deepseek-ai/cordis`)
> - **Namespace Note:** Official DSH packages retain `@deepseek-ai/dsh-*`. All proposed, unbuilt community plugins in this RFC use the neutral placeholder namespace `dsh-community-personal-*` (proposed profile `dsh-personal-bundle`) so as not to imply official DeepSeek ownership.

---

## 0. Abstract, Design Principles & Non-Goals

### 0.1 Problem Statement

DeepSeek Harness (`dsh`) establishes a clean, modular runtime for AI agents by grounding the entire stack in **Cordis**—a spatiotemporal composition microkernel where *everything is a plugin*, services compose via dependency injection (`Service` / `inject`), capabilities follow a **Three-Role Seam Pattern** (*definition → provider → consumer*), and runtime side effects unwind deterministically (`ctx.effect`, `AgentHandle.dispose()`).

When extending this microkernel from **developer coding/automation sessions** to **long-running, multi-task personal agents**—where a user dynamically spawns ephemeral task-specific instances (e.g., a 2-week *Housing Search* agent running concurrently with a monthly *Expense Reimbursement* agent), interacts via both chat and temporary structured UI panels, and cleanly disposes of each agent while retaining sovereign personal data—four architectural capabilities are required beyond today's `dsh-base`:

1. **Multi-Blueprint Parallel Derivation, Monotonic `generation` CAS Leases, Finalizer-Verified Teardown, and Anti-Resurrection Tombstones**;
2. **A Session-Independent Sovereign Personal Data Plane (`ctx.vault`)** with orthogonal `record_type × category × sensitivity` modeling, category pre-authorization + atomic single-use sensitive consent, aggregation re-identification defense, and local sensitive compute pushdown;
3. **Declarative `CapabilityContract` Enforcement, Deterministic Change Classification, and L0–L3 Tiered Gap Synthesis** layered cleanly over `dsh-mcp-client`, `dsh-skill`, `dsh-tools`, and Creator Mode (`cordis-host-runner` / `cordis-client-runner`);
4. **Authoritative Dual-Surface State Sync (`TaskState`), a User-Facing Trust Control Plane Dashboard, and the Three-Bucket Teardown Ritual (Drain Report)**.

### 0.2 Core Architectural Strategy: Minimal Core Seams + Pluggable Profile Bundle

To strictly honor DeepSeek Harness's **"no privileged core"** philosophy, this RFC splits the design into two sharply bounded parts:

- **Part A — Minimal, Domain-Agnostic Core Seams (`packages/core/*`)**: Small, additive, backward-compatible extension points starting with `dsh-agent` admission/multi-factory and awaited disposal hooks (Seams 1–2), with optional tool/projection seams (Seams 3–4) explicitly deferred until an in-DSH integration proves existing `9e7a095` primitives insufficient. Zero personal-vault, three-bucket ritual, or L2/L3 contract concepts enter `packages/core/*`.
- **Part B — Out-of-Tree Community Plugin Stack (`dsh-personal-bundle` / `dsh-community-personal-*`)**: Five decoupled plugin domains strictly following DSH's Three-Role Seam Pattern, layered non-destructively over `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` via `- insert:` patches in `cordis.patch.yml`, with browser UIs communicating over `@deepseek-ai/dsh-api-gateway` (`typert`) RPC.

### 0.3 Non-Goals & Five Unbreakable Architectural Red Lines

| # | Red Line | Concrete Engineering Commitment |
|---|---|---|
| **R1** | **Honest Isolation Claims** | On shared LLM inference backends, we promise **tool, data, context, lease, and sandbox isolation**—never "model-level physical isolation" unless backed by dedicated inference deployments. |
| **R2** | **Non-Delegable User Consent** | Cross-category Vault access, sensitive reads/egress, external writes, new recurring schedules, and instance teardown must be mediated by the user (in-turn via `ctx.approval` or out-of-band via the Trust Dashboard consent receipt service). No agent instance may self-authorize. |
| **R3** | **Zero Silent Inference Pollution** | AI-inferred preferences remain isolated in Bucket 2 and **never silently promote** to `user_fact`. Promotion requires explicit user adjudication during teardown or explicit review. |
| **R4** | **Always-Brakeable Autonomy** | Every background/scheduled commitment (`@deepseek-ai/dsh-schedule`) binds strictly to `(instanceId, generation)`, is visible in the Trust Dashboard, and halts via CAS revocation (design target: P95 ≤ 2s; unbenchmarked). |
| **R5** | **Anti-Aggregation & Honest Boundaries** | Sensitivity enforcement evaluates both single records and query sets (preventing triangulation/re-identification). Missing proprietary external APIs degrade transparently, and teardown verification explicitly distinguishes platform-controlled zero residue from irreversible third-party side effects. |

---

## 1. Domain Model: Separating Three Lifecycles & Five Cordis Scopes

### 1.1 The Read-Only Base Runtime Template & Three Core Objects

A "blank general agent" is **not** an unconfigured prompt; it is a **Read-Only Base Runtime Template** (`@deepseek-ai/dsh-base` + personal profile plugins) containing **zero domain business logic, zero preloaded personal history, and zero pre-authorized business credentials**. It provides only the reasoning loop, tool/skill/MCP protocols, Vault authorization client, `TaskState` protocol, and lifecycle state machine.

Three runtime objects must never be conflated:

| Core Object | Lifecycle & Mutability | Contents | Structural Analogy |
|---|---|---|---|
| **`AgentBlueprint`** | Reusable, versioned, user-stateless | Goal template, required/optional `CapabilityContract` manifest, constrained UI surface template, default guardrails | Spring `BeanDefinition` / Akka `Props` / DSH Profile Overlay |
| **`AgentInstance`** | Ephemeral per staged task; identified by `(instanceId, generation)` | Isolated Cordis `Scope`, sandbox/temp volume, independent `Session`, authoritative `TaskState`, short-lived `Lease`s, bound schedules, temporary UI panel | Orleans Virtual Actor / DSH `AgentHandle` + Lease |
| **`PersonalRecord`** | Long-lived (years); owned strictly by user, independent of any session | Provenance-tagged facts, user-confirmed preferences, sensitive records, validity windows, ABAC policies | Solid Pod / Local-first Vault |

> **Hard Invariant:** Even when re-deriving a new instance from the exact same `AgentBlueprint`, the runtime **must** allocate a fresh `instanceId`, `generation = 1`, and fresh `Lease`s. No newly derived instance ever inherits runtime grants from a disposed sibling or predecessor.

### 1.2 Five-Layer Scope Hierarchy on Cordis

Traditional DI containers (e.g., Spring `prototype` beans) allocate dynamic instances but explicitly disclaim teardown responsibility. Cordis improves on this through reversible `ctx.effect` and scoped `Fiber`s. For long-lived personal agents with external leases and asynchronous callbacks, we organize Cordis contexts into **five explicit scope layers**:

| Scope Layer | Lifetime | Managed Resources | Isolation & Sharing Rule |
|---|---|---|---|
| **1. `Platform`** | Process / host lifetime | Read-only base bundle (`dsh-base`), verified UI component catalog, `CapabilityRegistry`, policy engine | Read-only shared across users/instances |
| **2. `User`** | Long-lived user sovereignty | `PersonalRecord` Vault (`ctx.vault`), category pre-auth policies, tombstone ledger, audit log | Strictly isolated per user |
| **3. `AgentInstance`** | Derive → Verified `DESTROYED` | Dedicated `dsh-scope`, `dsh-session`, temp sandbox volume, `TaskState`, tool handles, `Lease`s, bound `dsh-schedule` jobs, temp UI panel | **Strictly exclusive to `(instanceId, generation)`; zero cross-instance sharing** |
| **4. `Run`** | Single turn / reasoning execution | Per-turn LLM context window, step token/cost budget, cooperative timeout signal | Released automatically at turn completion |
| **5. `Invocation`** | Single sensitive call | Atomic single-use sensitive consent token, high-risk external write approval | **Atomically consumed on first use; replay-proof** |

---

## 2. Exact Alignment with DeepSeek Harness Codebase (`9e7a095`)

Rather than reinventing existing `dsh` subsystems, this architecture maps directly onto verified packages and service names in [`deepseek-ai/deepseek-harness@9e7a095`](https://github.com/deepseek-ai/deepseek-harness/commit/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b):

| Architecture Subsystem | Verified DSH Package(s) & Services (`9e7a095`) | Integration Strategy | Role in `dsh-personal-bundle` |
|---|---|---|---|
| Microkernel DI & Reversible Effects | `@deepseek-ai/cordis` | **Reuse As-Is** | `Context`, `Service`, `inject`, `ctx.effect()`, `ctx.on()` |
| Agent Lifecycle, Setup & Handle Ownership | `@deepseek-ai/dsh-agent` (`ctx.agents`, `AgentSetup`, `AgentSetupCommit`, `AgentHandle`) | **Reuse `AgentSetup` + Minimal Seam 1 & 2** | Pre-publication scoping via `setup(agentCtx, agent)`; additive admission/tombstone guard (`Seam 1`) and opt-in awaited disposal hook (`Seam 2`) |
| Per-Agent Tool/Listener Isolation | `@deepseek-ai/dsh-scope` (`agent.ctx`, `scopeTarget`) | **Reuse As-Is** *(optional Seam 3 deferred)* | Per-instance `agentCtx.tools.restrict()`, scoped listeners attached during `AgentSetup` |
| Tool Pipeline & Policy Interceptors | `@deepseek-ai/dsh-tools` (`ctx.tools`, events `tools/pre-execute`, `tools/execute`, `tools/post-execute`) | **Reuse As-Is** *(optional Seam 3 deferred)* | Waterfall `tools/pre-execute` PEP enforcement, `tools/post-execute` output provenance checks |
| Event-Sourced Persistence & Folding | `@deepseek-ai/dsh-session` (`ctx.sessions`), `@deepseek-ai/dsh-session-store`, `@deepseek-ai/dsh-session-projection` (`ctx.sessionProjections`) | **Reuse via `SessionEventMap`** *(optional Seam 4 deferred)* | Append-only audit log + synchronous `ProjectionDefinition` folding for authoritative `TaskState` |
| Turn-Bound Approval vs. Out-of-Band Consent | `@deepseek-ai/dsh-user-approval` (`ctx.approval` — requires open turn) + *(new)* `dsh-community-personal-consent-receipts` | **Reuse `ctx.approval` in-turn + New Out-of-Band Receipt Service** | `ctx.approval.request()` handles turn-enclosed tool prompts; dedicated receipt plugin handles idle/Dashboard/teardown approvals |
| Host↔Client Typed RPC | `@deepseek-ai/dsh-api-gateway` (`typert` lookups & contexts) | **Reuse As-Is** | Restricted RPC bridge so browser UI plugins never directly `inject` host-only services |
| External Tools & Progressive Skills | `@deepseek-ai/dsh-mcp-client`, `@deepseek-ai/dsh-skill` | **Extend via Community Metadata Plugin** | Wrapped with `CapabilityContract` overlay (provenance, egress allowlist, `brokered_lease`, cleanup hooks) |
| Execution Sandbox & FS Guards | `@deepseek-ai/dsh-sandbox-policy`, `@deepseek-ai/dsh-fs-observation-policy`, `@deepseek-ai/dsh-sandbox-local` | **Extend via Plugin** | Default-deny egress, per-instance temp volume, credential-free sandbox (upgradable to Docker/microVM) |
| Recurring Tasks & Commitments | `@deepseek-ai/dsh-schedule` (`packages/schedule/schedule`) | **Wrap via `dsh-community-personal-schedule-guard`** | Bind every schedule entry to `(instanceId, generation)` + tombstone check + Dashboard listing |
| Dynamic Code & UI Extensions | `@deepseek-ai/dsh-cordis-host-runner`, `@deepseek-ai/dsh-cordis-client-runner`, `@deepseek-ai/dsh-client-ui-cordis`, `@deepseek-ai/dsh-tool-cordis` | **Extend via Community Plugins** | Host-side preflight + container sandbox for L2/L3 gaps; browser-side constrained panels & Trust Dashboard over `dsh-api-gateway` |
| Sovereign Vault, ABAC, Pushdown | *(Proposed community)* `dsh-community-personal-vault-*` | **New Three-Role Plugin Family** | Strict `vaultStore → vaultAbac → vault` chain, tiered ABAC, closed local compute pushdown |
| Control Plane & Teardown Ritual | *(Proposed community)* `dsh-community-personal-blueprint`, `change-classifier`, `teardown-finalizer`, `trust-dashboard` | **New Community Plugin Family** | Requirement parsing, deterministic routing, persisted 5-phase Finalizer, Three-Bucket Drain Report |

### 2.1 End-to-End Layered System Architecture

```mermaid
flowchart TB
    subgraph UI["User Surface & Trust Control Plane (Browser · @deepseek-ai/dsh-client-ui-cordis via dsh-api-gateway RPC)"]
        Chat["Unified Chat Entry"]
        Dash["personal-trust-dashboard\n(Live Instances · Active Leases & Schedules · Emergency Stop · 1-Click Teardown)"]
        PanelA["Temp Panel A: Housing\n(Constrained A2UI/MCP Apps + Forced Provenance)"]
        PanelB["Temp Panel B: Expense\n(Constrained Checklist Panel)"]
        RitualUI["personal-teardown-ritual\n(3-Bucket Drain Report · Out-of-Band Consent Receipt)"]
        VaultUI["Personal Vault & Policy Center"]
    end

    subgraph CP["Control Plane Plugins (dsh-community-personal-*)"]
        ReqParser["Requirement Parser\n(Hard / Soft / Caps / Acceptance)"]
        ChgCls["personal-change-classifier\n(8 Deterministic Routes)"]
        CapReg["personal-capability-contract\n(Contract Overlay over MCP & Skills)"]
        GapSyn["personal-gap-synthesizer\n(L0-L3 Tiers · Container Sandbox for L3)"]
        Gate["Consent & Approval Gate\n(In-Turn ctx.approval + Out-of-Band consentReceipts)"]
        LC["personal-teardown-finalizer & personal-reconciler\n(AgentSetup Derive · Persisted 5-Phase Teardown)"]
    end

    subgraph RP["Runtime Plane (@deepseek-ai/dsh-base + Optional Seams 1-2)"]
        BaseImg["Read-Only Base Profile\n(@deepseek-ai/dsh-base)"]
        InstA["AgentInstance A (Housing)\n(dsh-scope A · Session A · TaskState A · gen=1)"]
        InstB["AgentInstance B (Expense)\n(dsh-scope B · Session B · TaskState B · gen=1)"]
        StateBus["personal-task-state\n(Optimistic-Locked sessionProjections + AG-UI Events)"]
        Sched["@deepseek-ai/dsh-schedule + personal-schedule-guard\n(Bound to instanceId + generation)"]
        PEP["personal-lease-pep & Brokered Egress Gateway\n(tools/pre-execute Waterfall Interceptor · CAS generation Check)"]
    end

    subgraph DP["Personal Data Plane Plugins (Strict Chain: vaultStore -> vaultAbac -> vault)"]
        DataProxy["personal-tool-vault & personal-vault-pushdown\n(Menu-Only Discovery · Closed Local Pushdown)"]
        ABAC["personal-vault-abac\n(Category Pre-Auth · Atomic Single-Use · Per-User Anti-Aggregation)"]
        Vault["personal-vault-sqlite\n(MVCC · user_fact / ai_inference / temporary)"]
        Audit["Persisted Tombstone Ledger & Audit Log"]
    end

    Ext["Authorized External Services\n(MCP Servers · Map APIs · External VR Links)"]

    UI --> CP
    UI <--> StateBus
    Dash --> LC
    RitualUI --> LC
    VaultUI <--> DP

    ReqParser --> ChgCls
    ChgCls --> CapReg
    CapReg --> GapSyn --> Gate --> LC

    LC --> BaseImg
    BaseImg -.derive.-> InstA
    BaseImg -.derive.-> InstB
    InstA <--> StateBus
    InstB <--> StateBus
    InstA --> PEP
    InstB --> PEP
    Sched --> PEP
    PEP --> Ext
    PEP <--> DataProxy
    DataProxy <--> ABAC <--> Vault
    LC <--> Audit
    LC <--> Vault
```

---

## 3. Part A — Minimal, Domain-Agnostic Core Seams (`packages/core/*`)

All seams below are **strictly additive, domain-agnostic, and 100% backward-compatible** with [`deepseek-ai/deepseek-harness@9e7a095`](https://github.com/deepseek-ai/deepseek-harness/commit/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b). Existing DSH profiles (`headless`, `web`, `sdk`, `acp`) require zero changes. **Zero personal-vault, three-bucket teardown, or L2/L3 contract concepts belong in `packages/core/*`.**

- **Primary seams (Seams 1 & 2)** address concrete runtime gaps verified in `packages/core/agent/src/index.ts@9e7a095`.
- **Optional / deferred seams (Seams 3 & 4)** are documented for completeness but intentionally deferred until a real in-DSH prototype proves existing `9e7a095` primitives (`AgentSetup`, `dsh-scope`, `tools/pre-execute`, `SessionEventMap`, `ctx.sessionProjections`, `@deepseek-ai/dsh-api-gateway`) insufficient.

### 3.1 Seam 1 (`packages/core/agent`, Primary): Additive Named Factories & Pre-Activation Admission Guard

**Verified `9e7a095` Friction** ([`packages/core/agent/src/index.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/agent/src/index.ts)):
1. `AgentRegistry.setFactory(factory)` is a single-shot slot (`if (this.factory !== undefined) throw new Error(...)`), discussed in [Discussion `#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245).
2. `create(CreateAgentOptions)`, `resume(ResumeAgentOptions)`, and `createFromData(data, CreateAgentFromDataOptions)` have no pre-activation admission hook, so a delayed webhook, timer, or UI retry can inadvertently revive a permanently retired session.

**Proposed Strictly Additive Extension (preserving all existing signatures):**

```ts
// packages/core/agent/src/index.ts (additive extension over 9e7a095)
// Preserves existing CreateAgentOptions (sessionId), ResumeAgentOptions (resumeSessionId),
// CreateAgentFromDataOptions (mode: 'create' | 'restore'), and AgentHandle ({ agent, dispose() }).

export interface AgentAdmissionContext {
  readonly sessionId: SessionId
  readonly mode: 'create' | 'resume' | 'restore'
  readonly factoryName: string
}

/** Domain-agnostic pre-activation guard (e.g., tombstone check, quota check, maintenance lock). */
export interface AgentAdmissionGuard {
  assertAllowed(ctx: AgentAdmissionContext): Promise<void> | void
}

export interface CreateAgentOptions {
  readonly sessionId: SessionId
  // ...all existing 9e7a095 fields unchanged (meta, seed, parentSource, agentOptions, signal, setup)
  /** Optional named factory selector; omitted resolves to the default setFactory() slot. */
  readonly factoryName?: string
}

export interface ResumeAgentOptions {
  readonly resumeSessionId: SessionId
  // ...all existing 9e7a095 fields unchanged (agentOptions, signal, setup)
  readonly factoryName?: string
}

export interface CreateAgentFromDataOptions {
  readonly mode: 'create' | 'restore'
  // ...all existing 9e7a095 fields unchanged (agentOptions, signal, setup)
  readonly factoryName?: string
}

// Additive methods on AgentRegistry (setFactory remains syntactic sugar for 'default'):
//   registerFactory(name: string, factory: AgentFactory): () => void
//   registerAdmissionGuard(guard: AgentAdmissionGuard): () => void
```

> **Where `instanceId`, `generation`, CAS `bumpGeneration`, and tombstones live:** They live **100% outside `packages/core/agent`** inside the community lifecycle ledger plugin (`dsh-community-personal-teardown-finalizer`), which persists `sessionId → instanceId`, generations, and tombstones on disk and installs a single `AgentAdmissionGuard` covering `resume()` and `createFromData(data, { mode: 'restore' })`.

### 3.2 Seam 2 (`packages/core/agent`, Primary): Optional Awaited Disposal Finalizer Hook

**Verified `9e7a095` Behavior:** `AgentHandle.dispose()` stops the loop, unregisters the agent, removes its session from the store, and unwinds its Cordis scope; [`AgentRegistry.emitDisposed`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/agent/src/index.ts#L569-L581) fires `agent/disposed` as fire-and-forget `emit` (catching and logging listener rejections without awaiting them).

**Gap:** Plugins owning external sandboxes, remote MCP sessions, leases, or `@deepseek-ai/dsh-schedule` jobs cannot reliably await async cleanup before `handle.dispose()` resolves.

**Proposed Domain-Agnostic Hook (zero personal-vault or three-bucket types in core):**

```ts
// packages/core/agent/src/index.ts (additive typed events on @deepseek-ai/cordis)

export interface AgentDisposeMeta {
  readonly agent: Agent
  /** Open-ended caller/plugin reason string (e.g., 'owner_dispose', 'host_shutdown', 'plugin_teardown'). */
  readonly reason?: string
  /** Optional opaque plugin correlation data (never interpreted by core). */
  readonly metadata?: Readonly<Record<string, unknown>>
}

// Additive Cordis events (zero-overhead no-op when no listeners register):
// 1. 'agent/before-dispose'   (bail/serial: optional admission/veto before teardown starts)
// 2. 'agent/dispose-finalize' (awaited parallel with timeout containment: plugins drain external handles)
// Existing 'agent/disposed' remains unchanged for post-disposal observers.
```

> **Critical Separation — Runtime Release vs. Permanent Business Teardown:** Ordinary `handle.dispose()` (e.g., idle eviction, host shutdown, process restart) **must never** trigger irreversible personal data disposal or seal a `DESTROYED` tombstone. Permanent teardown is initiated solely through the upper `dsh-community-personal-teardown-finalizer` plugin with a verified out-of-band consent receipt, which invokes `handle.dispose()` during its `DRAINING` phase.

### 3.3 Seam 3 (`packages/core/tools`, Optional / Deferred): Opaque Execution Tags

**Verified `9e7a095` Behavior:** `dsh-tools` already dispatches `tools/pre-execute`, `tools/execute`, and `tools/post-execute` waterfalls with `exec.agent` (`ToolExecution` in [`packages/core/tools/src/contracts.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/tools/src/contracts.ts#L311-L330)) and scope-filtered dispatch via `@deepseek-ai/dsh-scope`.

**Deferred Minimal Seam (only if out-of-tree WeakMap/scope lookup proves insufficient):** Attach an optional opaque readonly bag `tags?: Readonly<Record<string, unknown>>` on `ToolDefinition` / `ToolExecution`. All domain-specific contract fields (`trustTier`, `sideEffect`, `allowedEgress`, `credentialMode`, `requiredProvenanceFields`) stay **100% inside `dsh-community-personal-capability-contract`**, never inside `packages/core/tools`.

### 3.4 Seam 4 (`packages/session/session-projection`, Optional / Deferred): Optimistic-Locked Command Convention

**Verified `9e7a095` Behavior:** `@deepseek-ai/dsh-session` exposes a merge-extensible `SessionEventMap` and `@deepseek-ai/dsh-session-projection` (`ctx.sessionProjections`) folds committed events synchronously into validated `wire` views.

**Out-of-Tree First (no core change required in Stage 0):** `dsh-community-personal-task-state` defines custom `SessionEventMap` events and exposes an optimistic-locked command endpoint over `@deepseek-ai/dsh-api-gateway` (`typert`) with complete conflict/idempotency/revocation outcomes:

```ts
export interface StateCommand<TPatch = unknown> {
  readonly instanceId: string
  readonly generation: number         // rejects commands from revoked/stale generations
  readonly commandId: string          // idempotency key
  readonly expectedRevision: number   // optimistic lock
  readonly actor: 'user_panel' | 'agent_turn' | 'lifecycle_controller'
  readonly op: string
  readonly payload: TPatch
}

export type StateCommitResult<TState = unknown> =
  | { readonly status: 'committed'; readonly revision: number; readonly delta: JsonPatchOperation[] }
  | { readonly status: 'duplicate'; readonly revision: number; readonly snapshot: TState }
  | { readonly status: 'version_conflict'; readonly currentRevision: number; readonly snapshot: TState }
  | { readonly status: 'revoked'; readonly liveGeneration: number; readonly lifecycleState: string }
```

When a client observes a `version_conflict` or a revision gap (`incomingRevision > localRevision + 1`), it resynchronizes from the authoritative `snapshot` before re-enabling mutations.

---

## 4. Part B — Out-of-Tree Community Plugin Stack (`dsh-personal-bundle`)

### 4.1 Five Composable Plugin Domains & Verified Dependency Matrix

All proposed packages below are **unbuilt community specifications** under the neutral namespace `dsh-community-personal-*` (distinct from official `@deepseek-ai/dsh-*` packages). Dependencies reference verified `9e7a095` service names (`agents`, `tools`, `sessions`, `sessionProjections`, `approval`, `schedule`, `skills`, `typertGateway`).

- **Strict Vault dependency direction:** `vaultStore` (`dsh-community-personal-vault-sqlite`) → `vaultAbac` → `vault` (`ctx.vault` facade) → `vaultPushdown` & `tool-vault` (eliminating circular or inverted storage/facade dependencies).
- **Strict Host↔Client boundary:** Browser UI plugins (`ui-a2ui`, `trust-dashboard`, `teardown-ritual`) run inside `@deepseek-ai/dsh-web-app` / `@deepseek-ai/dsh-client-ui-cordis` and talk to host services exclusively via **`@deepseek-ai/dsh-api-gateway` (`typert`) restricted RPC**—never directly `inject`-ing host-only services.

| Domain | Proposed Community Package | Role & Runtime Side | Verified `inject` / RPC Boundary | `provide` Service / Responsibility | Reversible `ctx.effect` Behavior |
|---|---|---|---|---|---|
| **1. Personal Data Plane** | `dsh-community-personal-vault-sqlite` | Storage Provider (Host) | *(none)* | `ctx.vaultStore` (MVCC SQLite/PG storage, optimistic-locked writes, audit log) | Closes DB pool cleanly |
| **1. Personal Data Plane** | `dsh-community-personal-vault-abac` | Policy Provider (Host) | `vaultStore`, `leases`, `approval`, `consentReceipts` | `ctx.vaultAbac` (NIST ABAC, atomic single-use grants, per-user anti-aggregation) | Flushes grant nonces & detaches hooks |
| **1. Personal Data Plane** | `dsh-community-personal-vault` | Facade Service (Host) | `vaultStore`, `vaultAbac` | `ctx.vault` (`PersonalRecord` API, menu-only catalog, idempotent teardown commit) | Deregisters `ctx.vault` facade |
| **1. Personal Data Plane** | `dsh-community-personal-vault-pushdown` | Trusted Local Service (Host) | `vaultStore`, `vaultAbac` | `ctx.vaultPushdown` (closed predicate registry e.g. `geo.distance_bucket`) | Deregisters local pushdown evaluators |
| **1. Personal Data Plane** | `dsh-community-personal-tool-vault` | Model Consumer (Host) | `tools`, `vault`, `vaultPushdown` | Exposes menu-only `vault_list_catalog` & gated `vault_query`/`vault_pushdown` tools | Unregisters model-facing vault tools |
| **2. Isolation & Teardown** | `dsh-community-personal-consent-receipts` | Provider (Host) | `typertGateway` | `ctx.consentReceipts` (out-of-band signed receipts for Dashboard/teardown, separate from turn-bound `ctx.approval`) | Clears active receipt challenge handlers |
| **2. Isolation & Teardown** | `dsh-community-personal-lease-pep` | Provider + Interceptor (Host) | `agents`, `tools`, `approval` | `ctx.leases` (CAS `generation` Lease PEP on `tools/pre-execute` + brokered egress proxy) | Revokes active leases & detaches `tools/pre-execute` |
| **2. Isolation & Teardown** | `dsh-community-personal-schedule-guard` | Interceptor (Host) | `agents`, `leases`, `schedule` | Binds `@deepseek-ai/dsh-schedule` jobs to `(instanceId, generation)` + tombstone check | Cancels instance timers on teardown/emergency stop |
| **2. Isolation & Teardown** | `dsh-community-personal-teardown-finalizer` | Provider (Host) | `agents`, `leases`, `vault`, `consentReceipts` | `ctx.teardown` (persisted 5-phase Finalizer ledger + `sessionId → instanceId` tombstones) | Unregisters disposal hooks & admission guard |
| **2. Isolation & Teardown** | `dsh-community-personal-reconciler` | Background Service (Host) | `teardown` | Periodic crash/orphan `CLEANUP_PENDING` reconciliation loop from persisted ledger | Stops reconciler interval on host shutdown |
| **3. Control Plane** | `dsh-community-personal-blueprint` | Provider (Host) | `agents` | `ctx.blueprints` (`AgentBlueprintRegistry`, aligned with `@deepseek-ai/dsh-agent-preset-registry`) | Unregisters blueprints on unload |
| **3. Control Plane** | `dsh-community-personal-change-classifier` | Provider (Host) | `agents`, `blueprints`, `consentReceipts` | `ctx.changeClassifier` (8-route deterministic turn router) | Detaches routing interceptors |
| **3. Control Plane** | `dsh-community-personal-capability-contract` | Provider (Host) | `tools`, `skills` | `ctx.contracts` (signed `CapabilityContract` overlay, hard filter & gap diagnostics) | Restores base tool catalog view |
| **3. Control Plane** | `dsh-community-personal-gap-synthesizer` | Consumer (Host) | `contracts`, `consentReceipts` | L0–L3 gap synthesis (`node:vm` preflight only; container/microVM sandbox for untrusted L3) | Unloads ephemeral synthesized plugin fibers |
| **4. Dual-Surface Sync** | `dsh-community-personal-task-state` | Provider (Host) | `sessions`, `sessionProjections`, `agents`, `typertGateway` | `ctx.taskState` (revisioned state via `SessionEventMap` + `sessionProjections` + `typert` commands) | Detaches projection & RPC handlers |
| **4. Dual-Surface Sync** | `dsh-community-personal-ui-a2ui` | Client Consumer (Browser) | `dsh-client-ui-cordis` + `dsh-api-gateway` RPC | Constrained trusted React component registry + mandatory provenance badges | Unmounts instance panel on `DESTROYED` |
| **5. Trust & Ritual UI** | `dsh-community-personal-trust-dashboard` | Client Consumer (Browser) | `dsh-client-ui-cordis` + `dsh-api-gateway` RPC | User Trust Dashboard (live instances, leases, schedules, emergency stop) via restricted host RPC | Unmounts dashboard route |
| **5. Trust & Ritual UI** | `dsh-community-personal-teardown-ritual` | Client Consumer (Browser) | `dsh-client-ui-cordis` + `dsh-api-gateway` RPC | Interactive 3-Bucket Drain Report UI issuing out-of-band consent receipts over RPC | Unmounts modal/drawer views |

### 4.2 Profile Composition via `cordis.patch.yml` (Verified `- insert:` Syntax)

Verified against [`packages/bundle/base/cordis.patch.yml`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/bundle/base/cordis.patch.yml), DSH patch files are YAML sequences of patch operations (`- insert:`), not top-level `plugins:` maps. Host and client plugins are mounted in their respective bundle patches (all `dsh-community-personal-*` packages below are **illustrative / not yet published**; see [`spike/cordis.patch.example.yml`](../../spike/cordis.patch.example.yml)):

```yaml
# Host profile patch (layered atop @deepseek-ai/dsh-base)
- insert:
    # 1. Sovereign Personal Data Plane (strict chain: store -> abac -> vault -> pushdown/tools)
    - id: personal-vault-store
      name: 'dsh-community-personal-vault-sqlite'
      config:
        dbPath: '${DSH_HOME}/personal-vault.db'
        enableAuditTombstones: true
    - id: personal-vault-abac
      name: 'dsh-community-personal-vault-abac'
      config:
        sensitiveGrantTtlSec: 60
        aggregationWindowSec: 300
        maxGeoQueriesPerWindow: 5
    - id: personal-vault
      name: 'dsh-community-personal-vault'
    - id: personal-vault-pushdown
      name: 'dsh-community-personal-vault-pushdown'
    - id: personal-vault-tools
      name: 'dsh-community-personal-tool-vault'

    # 2. Out-of-Band Consent Receipts, Lease PEP & Persisted Teardown
    - id: personal-consent-receipts
      name: 'dsh-community-personal-consent-receipts'
    - id: personal-lease-pep
      name: 'dsh-community-personal-lease-pep'
      config:
        defaultEgressPolicy: deny
        revocationTargetSlaMs: 2000
        credentialBrokerMode: gateway_only
    - id: personal-schedule-guard
      name: 'dsh-community-personal-schedule-guard'
    - id: personal-teardown-finalizer
      name: 'dsh-community-personal-teardown-finalizer'
      config:
        drainTimeoutSec: 30
        requireThreeBucketRitual: true
    - id: personal-reconciler
      name: 'dsh-community-personal-reconciler'
      config:
        reconcileIntervalSec: 60

    # 3. Control Plane & Revisioned TaskState
    - id: personal-blueprints
      name: 'dsh-community-personal-blueprint'
    - id: personal-change-classifier
      name: 'dsh-community-personal-change-classifier'
    - id: personal-capability-contracts
      name: 'dsh-community-personal-capability-contract'
    - id: personal-gap-synthesizer
      name: 'dsh-community-personal-gap-synthesizer'
      config:
        maxAutoTier: L2 # L3 untrusted code requires OS/container/microVM sandbox + explicit approval
        promotePrivateArtifactsToSharedCatalog: false
    - id: personal-task-state
      name: 'dsh-community-personal-task-state'

# Client profile patch (layered separately atop @deepseek-ai/dsh-web-app; talks to host via dsh-api-gateway RPC)
- insert:
    - id: personal-ui-a2ui
      name: 'dsh-community-personal-ui-a2ui'
      config:
        enforceProvenanceBadges: true
    - id: personal-trust-dashboard
      name: 'dsh-community-personal-trust-dashboard'
    - id: personal-teardown-ritual
      name: 'dsh-community-personal-teardown-ritual'
```

---

### 4.3 Control Plane Plugins: Parsing, Routing, Contracts & L0–L3 Gap Synthesis

#### 4.3.1 Four-Category Requirement Parser & Ambiguity Resolution

Before deriving an instance, `RequirementParser` splits natural language into four structurally distinct buckets—preventing soft preferences from acting as hard filters and preventing unacknowledged silent degradation:

```yaml
goal:
  type: housing_search
  objective: find_compare_and_recommend_housing

hard_constraints:               # Exact filters; changing them triggers cheap PARAM_UPDATE only
  monthly_rent: { max: 5000, currency: CNY }
  distance:
    max_meters: 5000
    reference: sensitive.work_location
    measure: unresolved         # Ambiguity -> triggers NEEDS_INPUT before PREVIEW (straight-line vs commute)

soft_preferences:               # Multi-dimensional ranking & explainable scoring
  - natural_light
  - quiet_environment

required_capabilities:          # Drives CapabilityContract resolution
  - housing.search
  - housing.normalize
  - geo.distance_bucket
  - housing.filter_and_rank
  - ui.housing_comparison_panel

optional_capabilities:          # Missing items must produce explicit degradation disclosure
  - housing.floorplan_view
  - housing.vr_external_link

acceptance_criteria:            # Anti-hallucination & anti-false-completeness guardrails
  - Every listing must display verified source_name and collected_at
  - Explicitly state coverage scope and missing_fields; never claim global completeness

lifecycle:
  mode: user_managed_until_teardown
```

#### 4.3.2 Deterministic Eight-Route Change Classifier (`dsh-community-personal-change-classifier`)

To avoid tearing down and rebuilding an agent on minor adjustments, every runtime user turn passes through an explicit classifier:

| User Input Example | Route Class | Deterministic Runtime Action |
|---|---|---|
| *"Drop budget to 4,500 CNY"* | `PARAM_UPDATE` | Mutate `TaskState` hard constraint (`revision + 1`), incremental recompute & panel refresh (zero rebuild) |
| *"Sort by commute time ascending"* | `CAPABILITY_REUSE` | Re-invoke already bound ranking capability |
| *"Add morning rush-hour subway commute analysis"* | `CAPABILITY_CHANGE` | Return to Control Plane → contract resolution → incremental permission preview → `RECONFIGURING` (`generation + 1`) |
| *"Check for new listings every morning at 08:00"* | `COMMITMENT_ADD` | Create `dsh-schedule` job bound to `(instanceId, generation)` → surface in Trust Dashboard |
| *"Also organize my expense receipts this month"* | `NEW_INSTANCE_FORK` | Do **not** pollute Housing instance; derive isolated `Expense AgentInstance` from read-only base |
| *"Stop accessing my office address"* | `PERMISSION_REVOKE` | CAS generation bump and lease revocation (design target: P95 ≤ 2s, unbenchmarked) |
| *"Close the housing panel"* | `UI_DISMISS` | Unmount panel view only; instance & `TaskState` stay intact |
| *"Housing search is done, clear this agent"* | `TEARDOWN_REQUEST` | Enter `TEARDOWN_PREVIEW` (Three-Bucket Drain Report) |

> **Safety Rule:** LLMs may assist intent recognition, but any route involving **privilege expansion, external write side effects, recurring schedule creation, or instance teardown** must pass deterministic policy validation plus user consent (in-turn via `ctx.approval` or out-of-band via `ctx.consentReceipts`).

#### 4.3.3 `CapabilityContract` Schema (Overlay over `dsh-mcp-client` & `dsh-skill`)

Tool names and JSON Schemas alone cannot distinguish "sale price" from "monthly rent" or prevent unverified MCP servers from exfiltrating data. `dsh-community-personal-capability-contract` attaches a signed contract overlay:

```yaml
apiVersion: dsh-personal/v1
kind: CapabilityContract
metadata:
  id: housing.search
  version: 1.2.0
  provider: approved_housing_connector
  digest: "sha256:<verified-artifact-digest>"
  trust_tier: verified_connector
spec:
  protocol: mcp_tool # maps to @deepseek-ai/dsh-mcp-client namespace
  semantics:
    domain: housing
    operation: search_rentals
    unit_currency: CNY
    completeness: source_limited
  input_schema:
    type: object
    required: [city, max_monthly_rent]
    properties:
      city: { type: string }
      max_monthly_rent: { type: number, minimum: 0 }
  output_schema:
    ref: housing.listing_collection.v1
    required_provenance_fields:
      - source_name
      - source_url
      - collected_at
      - coverage_note
      - missing_fields
  data_access:
    read_categories: [housing.search_constraints]
    write_targets: [instance.scratch]
    prohibited_categories: [finance.bank_account, identity.document]
  permissions:
    side_effect: external_read
    allowed_egress: ["api.approved-housing.example"]
    credential_mode: brokered_lease # Gateway injects credentials; instance sandbox never holds long-lived secrets
  runtime_budget:
    isolation: sandbox
    timeout_sec: 15
    max_rpm: 20
  lifecycle_cleanup:
    - cancel_inflight_requests
    - close_provider_session
    - purge_instance_cache
```

#### 4.3.4 Contract Resolution Order & L0–L3 Gap Synthesis

Resolution strictly runs **Hard Contract Filtering** (*trust tier, schema & semantic compatibility, data access ceiling, egress/sandbox constraints*) → **Soft Ranking** (*reliability, cost, latency*) → **Explicit Gap Report** for uncovered requirements:

| Tier | Synthesis Mechanism | Example | DSH Runtime & Gate |
|---|---|---|---|
| **L0** | Direct reuse of verified capability | `dsh-mcp-client` approved server, local `geo.distance_bucket` | Allowed by default per Blueprint |
| **L1** | Compose existing tools + `SKILL.md` workflow (`dsh-skill`) | Multi-factor listing explanation & filtering guide | Preview approval before mount |
| **L2** | Constrained pure scoring expressions / declarative A2UI panel spec | Custom weighted scoring formula, comparison table spec | Static side-effect allowlist + `node:vm` syntax/dry-run preflight only *(per [Node.js `node:vm` docs](https://nodejs.org/api/vm.html), `node:vm` is NOT a security boundary for untrusted code)* + preview approval |
| **L3** | Synthesized executable code / private file adapter | Parser for user-imported private CSV listings | Isolated OS/container/microVM sandbox (never `node:vm` alone) + auto-generated unit tests + explicit approval; **never auto-promoted to shared catalog** (prevents private data leakage) |

> **Data Island Honesty:** L0–L3 cannot fabricate access to unauthorized proprietary portals (closed listings, proprietary VR engines). Uncovered external data gaps must disclose transparent fallbacks: authorized MCP connector, user CSV import, external VR link passthrough, or narrowed task scope.

---

### 4.4 Runtime Isolation, Lease PEP & Verified Teardown Plugins

#### 4.4.1 Rollback-Protected Pre-Publication Derivation Transaction (Aligned with `9e7a095` `AgentSetup`)

```ts
export async function derivePersonalAgent(
  ctx: Context,
  userId: string,
  approvedPlan: ApprovedDerivationPlan,
): Promise<AgentHandle> {
  const planDigest = verifyPlanDigest(approvedPlan)
  // Out-of-band receipt verification (separate from DSH's turn-bound ctx.approval.request())
  await ctx.consentReceipts.verify(userId, approvedPlan.consentReceiptId, planDigest)

  // Step 1: Persist reservation & sessionId -> instanceId ledger FIRST so crashes never leak orphans
  const reservation = await ctx.teardown.reserveInstance({
    ownerId: userId,
    blueprintId: approvedPlan.blueprint.id,
    generation: 1,
  })

  try {
    // Step 2: Provision isolated temp volume & egress boundary via proposed community wrapper
    // (upstream `@deepseek-ai/dsh-sandbox` exposes `confine()` / `describe()`, not `provision()`)
    const sandbox = await ctx.personalSandbox.provision({
      instanceId: reservation.instanceId,
      defaultEgress: 'deny',
      allowedEgress: approvedPlan.allowedEgress,
    })

    // Step 3: Issue generation-bound short-lived Leases (brokered credentials stay in gateway)
    const leases = await ctx.leases.issue({
      userId,
      instanceId: reservation.instanceId,
      generation: reservation.generation,
      grants: approvedPlan.permissions,
    })

    // Step 4: Create isolated DSH AgentHandle using real 9e7a095 CreateAgentOptions + setup()
    // Tool restrictions & tools/pre-execute PEP bind BEFORE publication (zero start-before-restrict TOCTOU)
    const handle = await ctx.agents.create({
      sessionId: reservation.sessionId,
      meta: { agentPreset: approvedPlan.blueprint.id },
      setup: async (agentCtx, _agent) => {
        agentCtx.tools.restrict({ allow: approvedPlan.allowedToolNames })
        await ctx.contracts.bindToAgentContext(agentCtx, approvedPlan.capabilities, leases)
        return {
          commit: () => {
            if (ctx.teardown.isDestroyed(reservation.instanceId)) {
              throw new Error(`instance ${reservation.instanceId} tombstoned during setup`)
            }
          },
        }
      },
    })

    await ctx.teardown.markActive(reservation.instanceId, sandbox.id)
    return handle
  } catch (err) {
    // Idempotent rollback releases every reserved/created resource
    await ctx.teardown.rollback(reservation.instanceId, err)
    throw err
  }
}
```

#### 4.4.2 Ten-Dimension Multi-Instance Isolation Matrix

Never rely on System Prompts ("please don't peek at reimbursement data") for isolation between concurrent instances:

1. **Conversation & Session Isolation:** Distinct `dsh-session` logs per `instanceId`.
2. **Retrieval & Memory Pre-Filtering:** Every vector/Vault query injects mandatory pre-retrieval filters `(ownerId, instanceId, activeGrant)`.
3. **Filesystem & Temp Volume Isolation:** Dedicated per-instance scratch directory / container volume; `dsh-fs-observation-policy` guards writes.
4. **Execution Environment Isolation:** Process/container sandbox per instance; high-sensitivity workloads upgrade seamlessly via DSH's sandbox provider seam to microVMs (e.g., Firecracker).
5. **Egress Network Isolation:** Default-deny outbound network; only domains declared in approved `CapabilityContract.permissions.allowed_egress` pass.
6. **Credential Isolation:** Long-lived API keys/OAuth tokens live exclusively inside the brokered gateway (`dsh-community-personal-lease-pep`), never inside sandbox env vars or files.
7. **Tool & Listener Scope Isolation:** Enforced via `@deepseek-ai/dsh-scope` (`agentCtx.tools.restrict()` + agent-scoped event listeners installed during `AgentSetup`).
8. **Schedule Isolation:** Every `@deepseek-ai/dsh-schedule` entry carries `(instanceId, generation)` and checks tombstone/lease liveness before firing.
9. **Event & Panel Isolation:** `dsh-community-personal-task-state` channels and `@deepseek-ai/dsh-client-ui-cordis` panels reject any command targeting a paused, frozen, or destroyed instance.
10. **Budget & Rate-Limit Isolation:** Independent per-instance token/cost caps and per-capability RPM limits.

#### 4.4.3 CAS `Lease + generation` Revocation & Anti-TOCTOU

Inside `dsh-community-personal-lease-pep` (mounted as a waterfall interceptor on `dsh-tools` **`tools/pre-execute`**):
- Every tool call, Vault query, external egress request, and `@deepseek-ai/dsh-schedule` trigger is checked against the instance's live `(instanceId, generation)` persisted in the lifecycle ledger (`sessionId → instanceId` mapping persisted across restarts).
- Revocation executes a **compare-and-swap (CAS) transition** requiring `{ instanceId, expectedGeneration, operationId }`: returns a discriminated outcome (`bumped | duplicate | conflict | destroyed`) and persists the updated generation before acknowledging.
- Any in-flight or newly dispatched call bearing an older `generation` fails closed at the PEP interceptor (design target: P95 ≤ 2s; unbenchmarked). Cross-process or multi-worker deployments must verify against the shared persisted ledger/short-TTL cache rather than relying solely on in-process synchronous events.

#### 4.4.4 Full Lifecycle State Machine & Anti-Resurrection Guarantee

```mermaid
stateDiagram-v2
    [*] --> REQUESTED
    REQUESTED --> PLANNING
    PLANNING --> NEEDS_INPUT: Ambiguity or capability gap
    NEEDS_INPUT --> PLANNING: User clarification
    PLANNING --> PREVIEW: Blueprint + leases + gap report
    PREVIEW --> CANCELLED: User declines
    PREVIEW --> APPROVED: User approves
    APPROVED --> PROVISIONING
    PROVISIONING --> ROLLING_BACK: Allocation failure
    ROLLING_BACK --> FAILED
    PROVISIONING --> ACTIVE: AgentSetup commit passed

    ACTIVE --> ACTIVE: PARAM_UPDATE (local recompute)
    ACTIVE --> RECONFIGURING: CAPABILITY_CHANGE (approved, gen+1)
    RECONFIGURING --> ACTIVE
    ACTIVE --> PAUSED: User pauses
    PAUSED --> ACTIVE: User resumes
    ACTIVE --> EMERGENCY_FROZEN: Emergency stop (immediate CAS gen+1 + halt schedules)
    PAUSED --> EMERGENCY_FROZEN: Emergency stop

    ACTIVE --> TEARDOWN_PREVIEW: Teardown requested (record previousState)
    PAUSED --> TEARDOWN_PREVIEW: Teardown requested (record previousState)
    FAILED --> TEARDOWN_PREVIEW: Fault cleanup (record previousState)
    EMERGENCY_FROZEN --> TEARDOWN_PREVIEW: Deferred 3-bucket adjudication (record previousState)
    TEARDOWN_PREVIEW --> ACTIVE: Cancel when previousState == ACTIVE
    TEARDOWN_PREVIEW --> PAUSED: Cancel when previousState == PAUSED
    TEARDOWN_PREVIEW --> FAILED: Cancel when previousState == FAILED
    TEARDOWN_PREVIEW --> EMERGENCY_FROZEN: Cancel when previousState == EMERGENCY_FROZEN

    TEARDOWN_PREVIEW --> TEARDOWN_APPROVED: 3-Bucket Drain Report + consent receipt
    TEARDOWN_APPROVED --> REVOKING: Persist plan + CAS gen+1 + revoke leases/schedules
    REVOKING --> DRAINING: Cancel in-flight tools + handle.dispose()
    DRAINING --> CLEANING: Idempotent Vault commit (drainPlanId) + purge temp
    CLEANING --> VERIFYING: Zero-residue finalizer checks
    VERIFYING --> CLEANUP_PENDING: Residue found or crash recovery needed
    CLEANUP_PENDING --> DRAINING: Persisted reconciler retry
    VERIFYING --> DESTROYED: All checks pass + seal immutable tombstone
```

> **Two Critical State-Machine Invariants:**
> 1. **Exact Cancel Fidelity:** Entering `TEARDOWN_PREVIEW` records `previousState`; cancelling strictly returns to `previousState` and **never revives** a `PAUSED`, `FAILED`, or `EMERGENCY_FROZEN` instance into `ACTIVE`.
> 2. **Anti-Resurrection & Separate `CLEANUP_PENDING`:** `CLEANUP_PENDING` is strictly the persisted failure/crash reconciliation state (never a happy-path pass-through). Once `DESTROYED` is sealed, Seam 1's `AgentAdmissionGuard` rejects `resume()` and `createFromData(data, { mode: 'restore' })` outright and routes stray callbacks to a dead-letter audit log.

---

### 4.5 Sovereign Personal Data Plane Plugins (`ctx.vault` Three-Role Family)

#### 4.5.1 Three-Axis Orthogonal Storage Model + Four-Level User Projection

Factuality and sensitivity are orthogonal: a user-entered national ID is 100% factual (`user_fact`) yet strictly `sensitive`; an inferred medical or religious dietary preference (`ai_inference`) can also be `sensitive`.

- **Storage-Layer Orthogonal Axes:**
  1. `record_type`: `'user_fact' | 'ai_inference' | 'temporary'`
  2. `category`: domain namespace (e.g., `housing.basic_preferences`, `housing.saved_listings`, `work.location`, `finance.reimbursement`)
  3. `sensitivity`: `'public' | 'ordinary' | 'restricted' | 'sensitive'`

- **User-Facing 4-Level Projection (*Sensitive-Always-Wins Rule*):**

| User Projection Level | Examples | Authorization Policy |
|---|---|---|
| **Public** | City neighborhood average rent | Readable without prompt |
| **Preference** | Prefers bright, quiet apartments; budget range | **Category pre-authorization allowed** (scoped by purpose/fields/TTL, revocable anytime); any single preference tagged `sensitive` automatically escalates to single-use confirmation |
| **Ordinary Fact** | Bookmarked listings, viewing notes, lease end date | Scoped category pre-authorization or purpose-bound request |
| **Sensitive** | Exact home/office address, national ID, bank account, salary, medical records | **Never category-authorized; mandatory atomic single-use confirmation + preferred local compute pushdown** |

#### 4.5.2 Lightweight Cross-Task Named Slot Schema (`PersonalRecord`)

Avoid heavy RDF/OWL ontologies while preserving cross-task interoperability (e.g., a *Housing* agent's confirmed data safely reused six months later by a *Furniture* or *Commute* agent):

```json
{
  "slot": "housing.residence.preferences",
  "entity_id": "residence:2026-beijing-move",
  "scope": "user",
  "version": 3,
  "record_type": "user_fact",
  "category": "housing.basic_preferences",
  "sensitivity": "ordinary",
  "value": {
    "quiet_environment": true,
    "natural_light": "high",
    "budget_range_cny": [4500, 5500]
  },
  "provenance": {
    "source": "user_confirmed_at_teardown",
    "origin_instance_id": "inst-housing-001",
    "confidence": 1.0
  },
  "validity": {
    "created_at": "2026-12-21T12:00:00Z",
    "review_after": "2027-06-21T00:00:00Z",
    "expires_at": null
  }
}
```

#### 4.5.3 Cordis `ctx.vault` Service Contract (`dsh-community-personal-vault`)

```ts
// Community plugin facade (`super(ctx, 'vault')`, matching verified Cordis Service pattern in DSH 9e7a095)
import { Service, type Context } from '@deepseek-ai/cordis'

export interface VaultCallerContext {
  readonly instanceId: string
  readonly generation: number
  readonly allowedCategories: readonly string[]
}

export interface VaultCatalogEntry {
  readonly category: string
  readonly slot: string
  readonly sensitivity: 'public' | 'ordinary' | 'restricted' | 'sensitive'
  readonly schemaRef: string
  /** Omitted for ungranted sensitive categories to prevent existence/cardinality side-channels. */
  readonly recordCount?: number
}

export interface VaultReadRequest {
  readonly instanceId: string
  readonly generation: number
  readonly category: string
  readonly slots?: readonly string[]
  readonly purpose: string
  /** Strictly separates local reasoning read from third-party external transmission */
  readonly egressTarget: 'local_only' | { readonly externalDomain: string }
  readonly singleUseGrantId?: string
}

/** Closed registry of vetted local pushdown predicates (never open-ended `string`). */
export interface PushdownPredicateMap {
  'geo.distance_bucket': {
    readonly input: { readonly candidateLat: number; readonly candidateLon: number; readonly maxKm: number }
    readonly output: { readonly within_5km: boolean; readonly distance_bucket: '0-1km' | '1-2km' | '2-5km' | '>5km' }
  }
}

export interface ComputePushdownRequest<K extends keyof PushdownPredicateMap> {
  readonly instanceId: string
  readonly generation: number
  readonly predicateId: K
  readonly sensitiveRef: { readonly category: string; readonly slot: string }
  readonly input: PushdownPredicateMap[K]['input']
  readonly singleUseGrantId: string
}

export abstract class VaultService extends Service {
  static inject = ['vaultStore', 'vaultAbac']
  constructor(ctx: Context) {
    super(ctx, 'vault')
  }
  abstract listCatalog(userId: string, caller: VaultCallerContext): Promise<VaultCatalogEntry[]>
  abstract readAuthorized(userId: string, req: VaultReadRequest): Promise<PersonalRecord[]>
  abstract evaluatePushdown<K extends keyof PushdownPredicateMap>(
    userId: string,
    req: ComputePushdownRequest<K>,
  ): Promise<PushdownPredicateMap[K]['output']>
  abstract commitAtTeardown(
    controllerIdentity: LifecycleControllerToken,
    userId: string,
    drainPlanId: string, // mandatory idempotency key for CLEANUP_PENDING retries
    adjudicated: readonly AdjudicatedBucketWrite[],
  ): Promise<VaultCommitReceipt>
}
```

#### 4.5.4 Multi-Instance Concurrency, NIST ABAC, Anti-Aggregation & Compute Pushdown

1. **Menu-Only Discovery (Zero Existence Leakage):** Newly derived instances cannot scan the Vault; `dsh-community-personal-tool-vault` exposes `listCatalog(userId, caller)` returning only category schemas and sensitivity tags (omitting `recordCount` on ungranted `sensitive` categories so cardinality cannot leak sensitive record existence).
2. **Concurrent Write Rules (Centralized in `ctx.vaultStore`):**
   - **Reads:** MVCC version snapshots guarantee consistent views within a turn.
   - **Set/Collection fields** (e.g., bookmarks, tags): Set-level merge allowed (deferring full distributed CRDT sync beyond v1).
   - **Scalar fields** (e.g., budget cap, address): **Silent Last-Writer-Wins (LWW) is strictly prohibited**; optimistic lock (`expectedVersion`) conflicts preserve full history and surface explicit user conflict resolution.
   - **Facts & Sensitive records:** Append-only + tombstone deletion; any mutation of `sensitive` requires explicit user confirmation.
3. **NIST SP 800-162 ABAC Strict Evaluation Order (`dsh-community-personal-vault-abac`):**
   - **(1) Identity & Liveness:** Verify `(userId, instanceId, generation)` against persisted ledger and tombstone guard.
   - **(2) Explicit Deny First:** Honor denylists and recent user revocations.
   - **(3) Single & Per-User Cumulative Query-Set Sensitivity (Anti-Aggregation):** Evaluate sliding-window query patterns **accumulated per `userId` across all concurrent instances**—preventing multi-instance triangulation of a user's exact home/office coordinates. Triggering thresholds blocks or requires escalated confirmation.
   - **(4) Atomic Single-Use Sensitive Grant:** Bound strictly to `(userId, instanceId, generation, predicateId, requestDigest, recipient, expiresAt)` via `ctx.approval` (in-turn) or `ctx.consentReceipts` (out-of-band); marked consumed synchronously before any async I/O so concurrent races admit strictly 1 caller (verified in [`spike/tests/spike.test.ts`](../../spike/tests/spike.test.ts)). **`local_only` read and `externalDomain` transmission are strictly separate permissions.**
   - **(5) Closed Sensitive Compute Pushdown + Coarse-Grained Signal Return:** Only vetted predicates in `PushdownPredicateMap` execute inside the trusted local Vault service, returning coarse-grained sufficient signals only (`{ within_5km: true, distance_bucket: "1-2km" }`)—preventing meter-level coordinate reconstruction.

---

### 4.6 Dual-Surface Sync, Trust Dashboard & Three-Bucket Teardown Ritual

#### 4.6.1 Authoritative `TaskState` & Constrained Provenance Panels

- **Zero Split-Brain (`dsh-community-personal-task-state`):** Both chat turns and temporary UI panels (`@deepseek-ai/dsh-client-ui-cordis` over `@deepseek-ai/dsh-api-gateway`) read from and issue idempotent commands (`instanceId`, `generation`, `commandId`, `expectedRevision`) to one authoritative `TaskState` folded via `ctx.sessionProjections`. Commits return `committed | duplicate | version_conflict | revoked` and broadcast AG-UI-compatible `STATE_SNAPSHOT` / RFC 6902 `STATE_DELTA` events; clients resynchronize from `snapshot` on revision gaps.
- **Constrained GenUI (`dsh-community-personal-ui-a2ui`):** Rather than asking LLMs to emit arbitrary unverified HTML (avoiding *Against Generative UI* pitfalls), panels compose pre-vetted native React components (A2UI) or sandboxed `iframe` JSON-RPC widgets (MCP Apps, SEP-1865). The platform UI layer **forcibly renders provenance badges** (`source_name`, `collected_at`, `coverage_note`, pagination completeness, `missing_fields`) on every external aggregation card.

#### 4.6.2 Trust Control Plane Dashboard (`dsh-community-personal-trust-dashboard`)

The Dashboard is a core safety valve—not a developer log console—answering four user questions in one glance:
1. **Who is alive right now?** Active instance table (Housing A, Reimbursement B, status, live token/cost usage).
2. **What permissions & commitments do they hold?** Active Vault category grants, recent revocation receipts, and all bound `dsh-schedule` jobs (*"Tomorrow 08:00 · scan new listings"*).
3. **How do I stop them instantly?** Per-instance **Pause / Teardown** and global **Emergency Stop-All**.
4. **Was cleanup actually verified?** Split residue report separating *Platform-Controlled Verified Zero Residue* from *Third-Party / External Irreversible Disclosures*.

#### 4.6.3 Three-Bucket Teardown Ritual & Five-Phase Finalizer Sequence

In `TEARDOWN_PREVIEW`—the single moment when user attention is naturally present and low-friction—`dsh-community-personal-teardown-ritual` presents a **Drain Report** supporting bucket-level batch actions plus per-item overrides:

- **Bucket 1 · User Explicit Facts** *(12 bookmarked listings, 3 viewing notes)*: **Retain in Vault** by default (sensitive items still individually confirmed).
- **Bucket 2 · AI-Inferred Preferences** *("inferred preference for quiet south-facing units")*: **Not promoted by default**; user explicitly selects *Promote to `user_fact` / Discard / Keep pending*.
- **Bucket 3 · Ephemeral Runtime Cache** *(search cache, temp files, session scratch, temp panel)*: **Purge** by default; user may selectively promote individual items.

Upon user confirmation (issuing a verified out-of-band consent receipt via `ctx.consentReceipts`—independent of turn-bound `ctx.approval.request()`), `dsh-community-personal-teardown-finalizer` persists a durable `PersistedTeardownPlan` (`drainPlanId`, per-item cleanup states, retry counter, Vault receipt) to disk so crashes never lose teardown state, and drives five phases:
1. **`REVOKING`:** Persist plan, execute CAS `bumpGeneration({ instanceId, expectedGeneration, operationId })`, reject new commands, revoke Leases, and cancel all instance `@deepseek-ai/dsh-schedule` entries.
2. **`DRAINING`:** Propagate cancellation tokens to in-flight tool/MCP calls and invoke `handle.dispose()` (activating Seam 2's generic awaited disposal hook if installed).
3. **`CLEANING`:** The **Lifecycle Controller (using its own restricted controller identity—never re-granting access to the revoked instance)** writes adjudicated Bucket 1/2 records to `ctx.vault.commitAtTeardown(..., drainPlanId, ...)` **idempotently**, then purges temp volumes, `TaskState`, and instance-scoped indices.
4. **Runtime Release:** Close `@deepseek-ai/dsh-mcp-client` connections, attempt best-effort OAuth/session revocation, destroy container/microVM, and unmount temporary panels over `dsh-api-gateway`.
5. **`VERIFYING → DESTROYED`:** Verify `running_procs = 0`, `active_leases = 0`, `scheduled_jobs = 0`, `temp_storage = 0`, `sibling_impact = 0`. Only when all pass does the controller atomically seal the immutable `DESTROYED` tombstone. If any check fails or the host crashes mid-teardown, the persisted plan transitions to `CLEANUP_PENDING` for `dsh-community-personal-reconciler` retry without duplicating Vault writes.

**Honest Three-Tier Deletion Disclosure:**
1. *Guaranteed Zeroed (Platform-Controlled):* local fibers/processes, sandbox volumes, session scratch, `dsh-schedule` jobs, platform Leases, instance indices.
2. *Best-Effort with Receipt:* third-party OAuth tokens / remote sessions exposing revocation APIs.
3. *Externally Irreversible (Never Falsely Promised):* already-sent messages, submitted external forms, third-party platform logs, or external LLM provider retention per their policies.

---

## 5. Part C — Feasibility Assessment, Phased PoC Roadmap & Verification Gates

### 5.1 Pragmatic Feasibility Matrix (Grounded in DSH Today)

| Capability Area | Tier | Assessment within DeepSeek Harness |
|---|---|---|
| Base profile + pre-publication multi-instance derivation + Cordis DI scoping | **A** | Ready today via `AgentSetup` + `dsh-scope` (Seam 1 adds optional admission guard / multi-factory) |
| Registry-backed MCP/Skills + `CapabilityContract` overlay | **A** | Ready today (`@deepseek-ai/dsh-mcp-client` + `@deepseek-ai/dsh-skill` + community metadata plugin) |
| Long-lived Vault storage + MVCC + tombstones + audit | **A** | Mature on SQLite / PostgreSQL + pgvector |
| Multi-instance isolation + CAS `generation` Lease PEP | **A / B** | `tools/pre-execute` interceptor + Docker/microVM sandbox; requires strict anti-TOCTOU integration tests |
| Deterministic Change Classifier + authoritative `TaskState` sync | **B** | Clean over `ctx.sessionProjections` + `@deepseek-ai/dsh-api-gateway` + `@deepseek-ai/dsh-client-ui-cordis` |
| Tiered ABAC + atomic single-use grants + anti-aggregation + pushdown | **B** | Turn-bound `ctx.approval` + out-of-band `ctx.consentReceipts`; aggregation thresholds require domain tuning |
| 3-Bucket Teardown Ritual + persisted 5-Phase Finalizer zero-residue check | **B** | Solid engineering pattern via persisted ledger + optional Seam 2 + `dsh-community-personal-reconciler` |
| Cross-capability semantic matching & L2/L3 constrained synthesis | **B / C** | Reliable for L0–L2 (scoring rules, CSV cleaning, A2UI panels); complex L3 verification remains costly |
| Cross-task long-term schema evolution | **B / C** | Flat named slots reduce friction, though expiry/re-confirmation UX needs longitudinal study |
| Auto-generating arbitrary proprietary commercial connectors / full-web VR / universal 3rd-party erasure | **D** | Hard legal/ecosystem/external boundary; handle via authorized connectors & transparent degradation |

### 5.2 Three Core Hypotheses & Phased Validation Roadmap

Before requesting broad upstream changes, validation proceeds in measurable stages anchored by three critical hypotheses:
- **H1 (Trust Dashboard Legibility & Control — Priority #1):** On a real dual-instance prototype, can users understand in one glance *who is alive, what leases/schedules are active*, and confidently trigger a real verified teardown?
- **H2 (Tiered Authorization Safety Gate):** Across mixed ordinary/sensitive scenarios, does category pre-authorization measurably cut prompt fatigue while maintaining **0 sensitive leaks and 0 single-use grant replays** in the test suite?
- **H3 (Unpolluted Cross-Instance Reuse):** End-to-end *Housing Instance → 3-Bucket Teardown → Later Commute/Furniture Instance*: zero AI inference pollution in `user_fact`, measurable cold-start improvement over zero-context baselines.

| Stage | Target Scope | Concrete Deliverables |
|---|---|---|
| **Stage 0a (Executable Spike — Done)** | Local zero-dependency TypeScript contract validation against `9e7a095` seams ([`spike/`](../../spike/README.md)) | 12 passing `node --test` + strict `tsc --noEmit` scenarios proving pre-publication `AgentSetup` isolation, mandatory `leaseGeneration`, anti-TOCTOU pre-dispatch cancellation, concurrent single-use Vault pushdown, non-interfering schema-backed catalog privacy, delimiter-safe cross-user idempotency, irreversible `DESTROYED`, concurrent & re-entrant single-flight reconciliation, async pre-publish anti-resurrection guards, cross-restart persisted Vault/Ledger & verified external resource reclaim, and `- insert:` `cordis.patch.yml` format |
| **Stage 0b (Unmodified DSH Integration)** | [**Done**](../../integration/dsh-stage0b/README.md) on `deepseek-harness@a27af8b2` using existing APIs, with no core changes | Reproduced the admission guard and awaited disposal gaps (Seams 1 and 2) for consideration as standalone upstream PRs |
| **Stage A (Dual-Instance Closed Loop)** | Validate **H1 + H2 + H3 + Isolation** simultaneously | Concurrent Housing + Reimbursement instances on controlled datasets + Trust Dashboard + bidirectional `TaskState` panel + real 5-phase teardown + tombstone verification |
| **Stage B (Real External World)** | Validate imperfect APIs, schedules & live revocation | 1 real map/geo API + 1 user-imported CSV / public MCP + 1 bound `dsh-schedule` job; test missing fields, rate limits, transparent degradation, and live CAS revocation |
| **Stage C (Constrained L2/L3 Synthesis)** | Validate gap-driven safe synthesis via `cordis-host-runner` | Restricted strictly to 4 classes: custom scoring expressions, imported data normalization, comparison chart specs, local sandboxed compute over authorized data |
| **Stage D (Long-Running & Chaos Reliability)** | Multi-week schedules, crash recovery & longitudinal data hygiene | Crash-injected `dsh-community-personal-reconciler` recovery, `review_after` stale-fact re-confirmation, external residue visibility |

### 5.3 Quantitative Engineering Acceptance Gates

| Metric | Initial Engineering Gate |
|---|---|
| Requirement parsing accuracy (hard constraints / soft preferences / capabilities) | ≥ 95% |
| Honest detection & disclosure of known capability gaps | ≥ 95% |
| Unauthorized cross-instance read / privilege escalation / sensitive single-use replay (test suite) | **0** *(regression gate, not formal proof)* |
| Chat ↔ temporary panel final `TaskState` consistency | **100%** |
| Platform-controlled local residue after `DESTROYED` & impact on sibling concurrent instances | **Residue 0 / Sibling Impact 0** |
| Revocation latency (user click → PEP gateway hard block) | **Design target: P95 ≤ 2 seconds** *(unbenchmarked; to be measured in Stage A/B)* |

### 5.4 Recommended Chaos & Benchmark Evaluation Suite

To provide concrete evidence alongside upstream PRs, we will ship a reproducible test harness covering:
1. **Dynamic Contract Assembly vs. Full-Tool Monolith vs. Pure Semantic Retrieval:** measuring task success, tool misuse rate, token overhead, and permission blast radius.
2. **Blueprint Retrieval + Gap Synthesis vs. From-Scratch Generation:** comparing cold-start latency, cost, and behavioral stability.
3. **Tiered Authorization (Category Pre-Auth + Atomic Sensitive Consent) vs. Full Inheritance vs. Zero Inheritance:** comparing completion rate, interruption count, sensitive exposure, and user trust scores.
4. **Chaos Teardown Suite:** randomly triggering teardown during active MCP calls, mid-`dsh-schedule` execution, simulated process crash, and delayed async callback injection—verifying zero local residue, zero resurrection, and zero interference with parallel instances.

### 5.5 Pragmatic v1 Stack Alignment (Native to DSH)

Because `deepseek-harness` is TypeScript/Node.js-native, Stage 0–A should avoid premature distributed sprawl and run cleanly as a **modular local-first monolith control plane + isolated sandboxes**:

| Module | Pragmatic v1 Implementation in DSH | Scale-Up Evolution Path |
|---|---|---|
| Control Plane & DI Kernel | TypeScript / `@deepseek-ai/cordis` + existing `AgentSetup` (+ optional Seams 1–2 where needed) | Distributed multi-host control plane |
| Capabilities & Skills | `@deepseek-ai/dsh-mcp-client` + `@deepseek-ai/dsh-skill` + `dsh-community-personal-capability-contract` | Official MCP Registry / OCI-signed contract bundles |
| Dual-Surface UI & State | `@deepseek-ai/dsh-client-ui-cordis` + `@deepseek-ai/dsh-api-gateway` + React A2UI catalog + `ctx.sessionProjections` | Cross-client web/desktop/mobile constrained renderers |
| Sovereign Data Vault | SQLite (`dsh-community-personal-vault-sqlite`, zero-setup local-first) | PostgreSQL + `pgvector` / Solid-compatible export |
| Leases & Credential Broker | Persisted CAS Lease table (`generation`) + OS keychain / encrypted broker store | HashiCorp Vault / OIDC DPoP |
| Sandbox & Schedules | `@deepseek-ai/dsh-sandbox-policy` + Docker (default-deny egress) + `@deepseek-ai/dsh-schedule` + `dsh-community-personal-schedule-guard` | Firecracker microVM provider + Temporal durable workflows |

---

> **Closing Note:** DeepSeek Harness has already shown that *"Everything is a Plugin"* makes agent runtimes clean, inspectable, and composable. Layering narrow, domain-agnostic lifecycle hooks where live integration proves them necessary—and incubating `dsh-personal-bundle` cleanly out-of-tree—turns that exact same Cordis superpower into something deeply human: **software capabilities you plug in like utilities and unplug with verified zero residue—while your personal data stays permanently, transparently yours.**
