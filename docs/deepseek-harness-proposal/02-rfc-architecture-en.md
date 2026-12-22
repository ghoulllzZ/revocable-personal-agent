# RFC: Revocable On-Demand Personal Agent Architecture on DeepSeek Harness (`dsh-personal-bundle`)

> **Status:** Draft Architecture Proposal / Community RFC  
> **Date:** 2026-12-22  
> **Companion Executive Pitch:** [01-pitch-en.md](./01-pitch-en.md)  
> **Chinese Technical Specification:** [02-rfc-architecture-zh.md](./02-rfc-architecture-zh.md)  
> **Origin Architecture Baseline:** [02-feasibility-and-architecture.md](../02-feasibility-and-architecture.md)  
> **Target Runtime:** `deepseek-ai/deepseek-harness` (`@deepseek-ai/dsh-*` & `@deepseek-ai/cordis`)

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

- **Part A — Four Minimal, General-Purpose Core Seams (`packages/core/*`)**: Small, backward-compatible extension points in `dsh-agent`, `dsh-tools`, `dsh-scope`, and `dsh-session`. When upper plugins are not loaded, `dsh` behaves identically to today. Every seam also benefits general coding, multi-engine, and enterprise DSH deployments.
- **Part B — Complete Upper Plugin Stack (`@deepseek-ai/dsh-personal-bundle`)**: Five decoupled plugin domains strictly following DSH's Three-Role Seam Pattern, layered non-destructively over `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` via `cordis.yml` / `cordis.patch.yml`.

### 0.3 Non-Goals & Five Unbreakable Architectural Red Lines

| # | Red Line | Concrete Engineering Commitment |
|---|---|---|
| **R1** | **Honest Isolation Claims** | On shared LLM inference backends, we promise **tool, data, context, lease, and sandbox isolation**—never "model-level physical isolation" unless backed by dedicated inference deployments. |
| **R2** | **Non-Delegable User Consent** | Cross-category Vault access, sensitive reads/egress, external writes, new recurring schedules, and instance teardown must be mediated by the user via `dsh-user-approval` / Trust Dashboard. No agent instance may self-authorize. |
| **R3** | **Zero Silent Inference Pollution** | AI-inferred preferences remain isolated in Bucket 2 and **never silently promote** to `user_fact`. Promotion requires explicit user adjudication during teardown or explicit review. |
| **R4** | **Always-Brakeable Autonomy** | Every background/scheduled commitment (`dsh-schedule`) binds strictly to `(instanceId, generation)`, is visible in the Trust Dashboard, and halts via CAS revocation (target P95 ≤ 2s). |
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

## 2. Exact Alignment with DeepSeek Harness Codebase

Rather than reinventing existing `dsh` subsystems, this architecture maps directly onto verified packages in `deepseek-ai/deepseek-harness`:

| Architecture Subsystem | Existing DSH Package(s) | Integration Strategy | Role in `dsh-personal-bundle` |
|---|---|---|---|
| Microkernel DI & Reversible Effects | `@deepseek-ai/cordis` | **Reuse As-Is** | `Context`, `Service`, `inject`, `ctx.effect()`, `ctx.on()` |
| Agent Lifecycle & Handle Ownership | `@deepseek-ai/dsh-agent` | **Minimal Seam 1 & 2** | Multi-factory/Blueprint derivation, `generation`, tombstone guard, multi-phase `dispose()` hooks |
| Per-Agent Tool/Listener Isolation | `@deepseek-ai/dsh-scope` | **Minimal Seam 3** | Per-instance `ctx.tools.restrict()`, scoped approval listeners, `(instanceId, generation)` context |
| Tool Pipeline & Policy Interceptors | `@deepseek-ai/dsh-tools` | **Minimal Seam 3** | Waterfall `tool/before-execute` PEP enforcement, `CapabilityContract` metadata validation |
| Event-Sourced Persistence & Folding | `@deepseek-ai/dsh-session`, `session-persistence-*`, `session-projection` | **Minimal Seam 4** | Append-only audit log + revisioned authoritative `TaskState` projection |
| Human-in-the-Loop Consent | `@deepseek-ai/dsh-user-approval` | **Reuse As-Is** | Fail-closed answerer chain for preview gates, sensitive single-use grants, external writes |
| External Tools & Progressive Skills | `@deepseek-ai/dsh-mcp-client`, `@deepseek-ai/dsh-skill` | **Extend via Metadata Plugin** | Wrapped with `CapabilityContract` (provenance, egress allowlist, `brokered_lease`, cleanup hooks) |
| Execution Sandbox & FS Guards | `@deepseek-ai/dsh-sandbox-policy`, `dsh-fs-observation-policy`, `sandbox-local` | **Extend via Plugin** | Default-deny egress, per-instance temp volume, credential-free sandbox (upgradable to Docker/microVM) |
| Recurring Tasks & Commitments | `@deepseek-ai/dsh-schedule` | **Wrap via `dsh-schedule-guard`** | Bind every schedule entry to `(instanceId, generation)` + tombstone check + Dashboard listing |
| Dynamic Code & UI Synthesis | `packages/extensions/*` (`tool-cordis`, `cordis-host-runner`, `cordis-client-runner`, `client-ui-cordis`) | **Extend via L2/L3 Synthesizer & Dashboard UI** | Host-side `node:vm` / container validation for L2/L3 gaps; browser-side constrained panels & Trust Dashboard |
| Sovereign Vault, ABAC, Pushdown | *(New)* `dsh-vault-*` | **New Three-Role Plugin Family** | Session-independent personal data plane, tiered ABAC authorization, local compute pushdown |
| Control Plane & Teardown Ritual | *(New)* `dsh-blueprint`, `dsh-change-classifier`, `dsh-teardown-*`, `dsh-trust-dashboard` | **New Plugin Family** | Requirement parsing, deterministic routing, Three-Bucket Drain Report, Finalizer Reconciler |

### 2.1 End-to-End Layered System Architecture

```mermaid
flowchart TB
    subgraph UI["User Surface & Trust Control Plane (Browser · packages/client + client-ui-cordis)"]
        Chat["Unified Chat Entry"]
        Dash["dsh-trust-dashboard\n(Live Instances · Active Leases & Schedules · Emergency Stop · 1-Click Teardown)"]
        PanelA["Temp Panel A: Housing\n(Constrained A2UI/MCP Apps + Forced Provenance)"]
        PanelB["Temp Panel B: Expense\n(Constrained Checklist Panel)"]
        RitualUI["dsh-teardown-ritual\n(3-Bucket Drain Report Adjudication)"]
        VaultUI["Personal Vault & Policy Center"]
    end

    subgraph CP["Control Plane Plugins (dsh-personal-bundle)"]
        ReqParser["Requirement Parser\n(Hard / Soft / Caps / Acceptance)"]
        ChgCls["dsh-change-classifier\n(8 Deterministic Routes)"]
        CapReg["dsh-capability-contract\n(Contract Overlay over MCP & Skills)"]
        GapSyn["dsh-gap-synthesizer\n(L0-L3 Tiers · cordis-host-runner Sandbox)"]
        Gate["Preview & Consent Gate\n(via dsh-user-approval)"]
        LC["dsh-teardown-finalizer & dsh-reconciler\n(Derive · Reconfigure · 5-Phase Teardown)"]
    end

    subgraph RP["Runtime Plane (dsh-base + Core Seams 1-4)"]
        BaseImg["Read-Only Base Profile\n(@deepseek-ai/dsh-base)"]
        InstA["AgentInstance A (Housing)\n(dsh-scope A · Session A · TaskState A · gen=1)"]
        InstB["AgentInstance B (Expense)\n(dsh-scope B · Session B · TaskState B · gen=1)"]
        StateBus["dsh-task-state\n(Optimistic-Locked session-projection + AG-UI Events)"]
        Sched["dsh-schedule + dsh-schedule-guard\n(Bound to instanceId + generation)"]
        PEP["dsh-lease-pep & Brokered Egress Gateway\n(dsh-tools Waterfall Interceptor · CAS generation Check)"]
    end

    subgraph DP["Personal Data Plane Plugins (Three-Role ctx.vault)"]
        DataProxy["dsh-tool-vault & dsh-vault-compute-pushdown\n(Menu-Only Discovery · Local Sensitive Compute)"]
        ABAC["dsh-vault-abac\n(Category Pre-Auth · Atomic Single-Use · Anti-Aggregation)"]
        Vault["dsh-vault-sqlite / dsh-vault-pg\n(MVCC · user_fact / ai_inference / temporary)"]
        Audit["Tombstone Ledger & Minimal Audit Log"]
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

## 3. Part A — Minimal Non-Breaking Core Seams (`packages/core/*`)

All four seams below are designed to be **small, strictly additive, and 100% backward-compatible**. Existing DSH profiles (`headless`, `web`, `sdk`, `acp`) require zero changes.

### 3.1 Seam 1 (`packages/core/agent`): Named Factories, Instance `generation`, and Tombstone Guard

**Current Friction:** `AgentRegistry.setFactory()` is single-shot and claimed at boot by `dsh-agent-loop` (also noted in upstream Discussion `#7245`). Additionally, `AgentRegistry.resume(sessionId)` has no built-in guard against resurrecting a permanently destroyed instance from a delayed external callback or timer.

**Proposed Seam:**

```ts
// packages/core/agent/src/types.ts (additive extension)

export interface AgentInstanceMeta {
  readonly instanceId: string
  readonly sessionId: string
  readonly blueprintId?: string
  readonly factoryName: string
  /** Monotonically increasing epoch; incremented atomically on revoke/reconfigure/teardown. */
  readonly generation: number
}

export interface AgentTombstoneGuard {
  isDestroyed(instanceId: string): Promise<boolean> | boolean
  assertLive(instanceId: string, expectedGeneration?: number): Promise<void> | void
}

export interface AgentCreateOptions {
  factoryName?: string // defaults to 'default' for full backward compatibility
  blueprintId?: string
  instanceId?: string
  metadata?: Record<string, unknown>
}

export interface AgentRegistry {
  // Existing single-shot API kept as syntactic sugar for registerFactory('default', factory)
  setFactory(factory: AgentFactory): () => void

  // Additive named factory registration (returns Cordis-compatible disposer)
  registerFactory(name: string, factory: AgentFactory): () => void

  // Additive tombstone guard registration (fail-closed if multiple guards register)
  registerTombstoneGuard(guard: AgentTombstoneGuard): () => void

  // Atomic generation bump (invalidates older leases without destroying the instance)
  bumpGeneration(instanceId: string, reason: string): Promise<number>

  create(options?: AgentCreateOptions): Promise<AgentHandle>
  resume(sessionId: string, options?: AgentCreateOptions): Promise<AgentHandle>
}
```

**Invariants:**
- If `registerTombstoneGuard` is installed, `resume()` and inbound event routing **must** check `isDestroyed(instanceId)` before instantiating any fiber/session—eliminating lazy-activation resurrection.
- `bumpGeneration()` executes atomically and emits `agent/generation-bumped` synchronously for immediate PEP cache invalidation.

### 3.2 Seam 2 (`packages/core/agent`): Optional Multi-Phase `dispose()` Finalizer Waterfall

**Current Behavior:** `AgentHandle.dispose()` cleanly executes a deterministic 5-step local teardown (stop loop → await exit → unregister → close session writer → unwind Cordis scope).

**Gap:** Plugins owning external sandboxes, brokered OAuth sessions, `dsh-schedule` commitments, or personal data disposition need structured pre- and post-hooks that can verify asynchronous cleanup—and report partial cleanup (`CLEANUP_PENDING`) honestly instead of silently swallowing errors.

**Proposed Seam:**

```ts
// packages/core/agent/src/lifecycle.ts (additive events on Cordis Context)

export interface DisposeContext {
  readonly meta: AgentInstanceMeta
  readonly reason: 'user_teardown' | 'rollback' | 'emergency_stop' | 'host_shutdown'
  readonly approvedDrainPlanId?: string
  /** Plugins register named finalizers that must pass before DESTROYED tombstone is sealed. */
  readonly finalizers: Set<string>
  readonly residueReport: TeardownResidueItem[]
}

export interface TeardownResidueItem {
  finalizer: string
  scope: 'platform_controlled' | 'third_party_best_effort' | 'external_irreversible'
  status: 'cleaned' | 'pending_retry' | 'irreversible_disclosed'
  detail: string
}

// Cordis typed events (no-op fast path if no listeners registered):
// 1. 'agent/before-dispose'  (bail/waterfall: may transition to TEARDOWN_PREVIEW if unapproved)
// 2. 'agent/revoking'        (parallel: bump generation, revoke leases, halt schedules)
// 3. 'agent/draining'        (parallel w/ timeout: cancel in-flight tool/MCP calls, kill sandbox)
// 4. 'agent/cleaning'        (serial: controller commits approved Vault items, purges temp volumes)
// 5. 'agent/verifying'       (parallel: every registered finalizer verifies zero local residue)
// 6. 'agent/disposed'        (final: sealed tombstone or CLEANUP_PENDING compensation state)
```

### 3.3 Seam 3 (`packages/core/tools` & `packages/core/scope`): Lease/Generation & Contract Metadata Carrier

**Current Behavior:** `dsh-tools` supports `defineTool`, `ctx.tools.execute()`, `ctx.tools.restrict(filter)`, and waterfall interception, while `dsh-scope` isolates per-agent dispatch.

**Proposed Seam:** Attach an immutable `executionMeta` object to every tool invocation context and optional `contract` metadata to tool definitions so zero-trust PEP plugins (`dsh-lease-pep`) can enforce CAS generation, egress allowlists, and credential brokering without forking `dsh-tools`:

```ts
export interface ToolContractMeta {
  contractId: string
  version: string
  trustTier: 'builtin' | 'verified_connector' | 'synthesized_l2' | 'synthesized_l3'
  sideEffect: 'pure_local' | 'external_read' | 'external_write' | 'vault_access'
  allowedEgress?: string[]
  credentialMode?: 'none' | 'brokered_lease'
  requiredProvenanceFields?: string[]
}

export interface ToolExecutionMeta {
  readonly instanceId: string
  readonly generation: number
  readonly runId: string
  readonly invocationId: string
  readonly blueprintId?: string
}
```

### 3.4 Seam 4 (`packages/core/session`): Revisioned Authoritative `TaskState` Command Seam

**Current Behavior:** `dsh-session` records append-only `SessionEvent` logs and folds state via `session-projection`.

**Proposed Seam:** Expose a lightweight optimistic-locked command dispatch helper on `session-projection` so chat turns and `client-ui-cordis` browser panels mutate the exact same typed `TaskState` projection with zero split-brain:

```ts
export interface StateCommand<TPatch = unknown> {
  readonly instanceId: string
  readonly commandId: string          // idempotency key
  readonly expectedRevision: number   // optimistic lock
  readonly actor: 'user_panel' | 'agent_turn' | 'lifecycle_controller'
  readonly op: string
  readonly payload: TPatch
}

export interface StateCommitResult<TState = unknown> {
  readonly revision: number
  readonly snapshot?: TState
  readonly delta: JsonPatchOperation[] // RFC 6902 (AG-UI STATE_DELTA compatible)
}
```

---

## 4. Part B — Complete Upper Plugin Stack (`@deepseek-ai/dsh-personal-bundle`)

### 4.1 Plugin Inventory & Three-Role Seam Matrix

Every plugin below follows DSH's **Three-Role Seam Pattern** (*Definition → Provider → Consumer*) and registers all hooks/resources via `ctx.effect()` so unloading cleanly reverses effects:

| Domain | Package Name | Three-Role | `inject` Dependencies | `provide` Service / Role | Reversible `ctx.effect` Behavior |
|---|---|---|---|---|---|
| **Control Plane** | `dsh-blueprint` | Definition + Provider | `agents` | `ctx.blueprints` (`AgentBlueprintRegistry`) | Unregisters blueprints on unload |
| **Control Plane** | `dsh-change-classifier` | Provider | `agents`, `blueprints`, `userApproval` | `ctx.changeClassifier` (8-route deterministic router) | Detaches turn-routing interceptors |
| **Control Plane** | `dsh-capability-contract` | Definition + Provider | `tools`, `skills` | `ctx.contracts` (hard contract filter + gap diagnostics over MCP/Skills) | Restores base tool catalog projection |
| **Control Plane** | `dsh-gap-synthesizer` | Consumer | `contracts`, `dynamicCordisRunner`, `userApproval` | L0–L3 gap handler hooking into Creator Mode `node:vm`/sandbox | Unloads ephemeral synthesized L2/L3 plugin fibers |
| **Runtime & Teardown** | `dsh-lease-pep` | Provider + Interceptor | `agents`, `tools`, `scope`, `userApproval` | `ctx.leases` (CAS `generation` Lease PEP + brokered egress proxy) | Revokes active leases & detaches `tool/before-execute` |
| **Runtime & Teardown** | `dsh-schedule-guard` | Interceptor | `agents`, `leases`, `schedule` | Binds `dsh-schedule` jobs to `(instanceId, generation)` + tombstone check | Cancels instance timers on `agent/revoking` |
| **Runtime & Teardown** | `dsh-teardown-finalizer` | Provider | `agents`, `leases`, `vault`, `userApproval` | `ctx.teardown` (5-phase Finalizer orchestrator + tombstone ledger) | Unregisters `agent/*` teardown waterfall listeners |
| **Runtime & Teardown** | `dsh-reconciler` | Background Service | `agents`, `teardown` | Periodic orphan/crash `CLEANUP_PENDING` compensation loop | Stops reconciler interval on host shutdown |
| **Personal Data Plane** | `dsh-vault` | **Definition** | *(none)* | `ctx.vault` abstract service contract (`PersonalRecord` + catalog) | Pure seam definition |
| **Personal Data Plane** | `dsh-vault-sqlite` / `dsh-vault-pg` | **Provider** | `vault` | MVCC storage, optimistic-locked writes, tombstone/audit persistence | Closes DB pool cleanly |
| **Personal Data Plane** | `dsh-vault-abac` | **Policy Provider** | `vault`, `leases`, `userApproval` | NIST ABAC engine, atomic single-use grants, aggregation detector | Flushes in-memory grant nonces & detaches hooks |
| **Personal Data Plane** | `dsh-vault-compute-pushdown` | **Trusted Local Service** | `vault`, `vaultAbac` | Local sensitive predicates (e.g., `geo.distance_bucket`) returning coarse signals | Deregisters local pushdown evaluators |
| **Personal Data Plane** | `dsh-tool-vault` | **Consumer** | `tools`, `vault`, `vaultAbac` | Exposes menu-only `vault_list_catalog` & gated `vault_query` tools | Unregisters model-facing vault tools |
| **Dual-Surface Sync** | `dsh-task-state` | Provider | `session`, `agents` | `ctx.taskState` (revisioned state + AG-UI `STATE_SNAPSHOT`/`STATE_DELTA`) | Detaches projection subscribers |
| **Dual-Surface Sync** | `dsh-ui-surface-a2ui` | Client Consumer | `taskState`, `clientUiCordis` | Constrained trusted React component registry + mandatory provenance badges | Unmounts instance panel on `agent/disposed` |
| **Trust & Ritual UI** | `dsh-trust-dashboard` | Client Consumer | `agents`, `leases`, `schedule`, `teardown` | User Trust Dashboard (live instances, leases, schedules, emergency stop) | Unmounts sidebar/dashboard route |
| **Trust & Ritual UI** | `dsh-teardown-ritual` | Client Consumer | `teardown`, `vault`, `userApproval` | Interactive 3-Bucket Drain Report UI + local-vs-external residue report | Unmounts modal/drawer views |

### 4.2 Profile Composition via `cordis.patch.yml` (Zero Core Forking)

Users opt into the personal revocable agent profile by layering `@deepseek-ai/dsh-personal-bundle` onto `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app`:

```yaml
# ~/.dsh/profiles/personal/cordis.patch.yml
# Stacks cleanly atop @deepseek-ai/dsh-base + @deepseek-ai/dsh-web-app
plugins:
  # 1. Sovereign Personal Data Plane (Three-Role Seam)
  - id: personal-vault-seam
    name: '@deepseek-ai/dsh-vault'
  - id: personal-vault-store
    name: '@deepseek-ai/dsh-vault-sqlite'
    config:
      dbPath: '${DSH_HOME}/personal-vault.db'
      enableAuditTombstones: true
  - id: personal-vault-abac
    name: '@deepseek-ai/dsh-vault-abac'
    config:
      sensitiveGrantTtlSec: 60
      aggregationWindowSec: 300
      maxGeoQueriesPerWindow: 5
  - id: personal-vault-pushdown
    name: '@deepseek-ai/dsh-vault-compute-pushdown'
  - id: personal-vault-tools
    name: '@deepseek-ai/dsh-tool-vault'

  # 2. Runtime Isolation, Lease PEP & Verified Teardown
  - id: personal-lease-pep
    name: '@deepseek-ai/dsh-lease-pep'
    config:
      defaultEgressPolicy: deny
      revocationBroadcastSlaMs: 2000
      credentialBrokerMode: gateway_only
  - id: personal-schedule-guard
    name: '@deepseek-ai/dsh-schedule-guard'
  - id: personal-teardown-finalizer
    name: '@deepseek-ai/dsh-teardown-finalizer'
    config:
      drainTimeoutSec: 30
      requireThreeBucketRitual: true
  - id: personal-reconciler
    name: '@deepseek-ai/dsh-reconciler'
    config:
      reconcileIntervalSec: 60

  # 3. Control Plane & Declarative Capability Contracts
  - id: personal-blueprints
    name: '@deepseek-ai/dsh-blueprint'
  - id: personal-change-classifier
    name: '@deepseek-ai/dsh-change-classifier'
  - id: personal-capability-contracts
    name: '@deepseek-ai/dsh-capability-contract'
  - id: personal-gap-synthesizer
    name: '@deepseek-ai/dsh-gap-synthesizer'
    config:
      maxAutoTier: L2 # L3 executable code always requires sandbox test + explicit approval
      promotePrivateArtifactsToSharedCatalog: false

  # 4. Dual-Surface State Sync & Trust Control Plane UI
  - id: personal-task-state
    name: '@deepseek-ai/dsh-task-state'
  - id: personal-ui-a2ui
    name: '@deepseek-ai/dsh-ui-surface-a2ui'
    config:
      enforceProvenanceBadges: true
  - id: personal-trust-dashboard
    name: '@deepseek-ai/dsh-trust-dashboard'
  - id: personal-teardown-ritual
    name: '@deepseek-ai/dsh-teardown-ritual'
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

#### 4.3.2 Deterministic Eight-Route Change Classifier (`dsh-change-classifier`)

To avoid tearing down and rebuilding an agent on minor adjustments, every runtime user turn passes through an explicit classifier:

| User Input Example | Route Class | Deterministic Runtime Action |
|---|---|---|
| *"Drop budget to 4,500 CNY"* | `PARAM_UPDATE` | Mutate `TaskState` hard constraint (`revision + 1`), incremental recompute & panel refresh (zero rebuild) |
| *"Sort by commute time ascending"* | `CAPABILITY_REUSE` | Re-invoke already bound ranking capability |
| *"Add morning rush-hour subway commute analysis"* | `CAPABILITY_CHANGE` | Return to Control Plane → contract resolution → incremental permission preview → `RECONFIGURING` (`generation + 1`) |
| *"Check for new listings every morning at 08:00"* | `COMMITMENT_ADD` | Create `dsh-schedule` job bound to `(instanceId, generation)` → surface in Trust Dashboard |
| *"Also organize my expense receipts this month"* | `NEW_INSTANCE_FORK` | Do **not** pollute Housing instance; derive isolated `Expense AgentInstance` from read-only base |
| *"Stop accessing my office address"* | `PERMISSION_REVOKE` | CAS `bumpGeneration()` → revoke associated Lease immediately (P95 ≤ 2s) |
| *"Close the housing panel"* | `UI_DISMISS` | Unmount panel view only; instance & `TaskState` stay intact |
| *"Housing search is done, clear this agent"* | `TEARDOWN_REQUEST` | Enter `TEARDOWN_PREVIEW` (Three-Bucket Drain Report) |

> **Safety Rule:** LLMs may assist intent recognition, but any route involving **privilege expansion, external write side effects, recurring schedule creation, or instance teardown** must pass deterministic policy validation and `dsh-user-approval`.

#### 4.3.3 `CapabilityContract` Schema (Overlay over `dsh-mcp-client` & `dsh-skill`)

Tool names and JSON Schemas alone cannot distinguish "sale price" from "monthly rent" or prevent unverified MCP servers from exfiltrating data. `dsh-capability-contract` attaches a signed contract overlay:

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
| **L2** | Constrained pure scoring expressions / declarative A2UI panel spec | Custom weighted scoring formula, comparison table spec | Static side-effect allowlist + `cordis-host-runner` (`node:vm`) dry-run + preview approval |
| **L3** | Synthesized executable code / private file adapter | Parser for user-imported private CSV listings | Isolated container sandbox + auto-generated unit tests + explicit approval; **never auto-promoted to shared catalog** (prevents private data leakage) |

> **Data Island Honesty:** L0–L3 cannot fabricate access to unauthorized proprietary portals (closed listings, proprietary VR engines). Uncovered external data gaps must disclose transparent fallbacks: authorized MCP connector, user CSV import, external VR link passthrough, or narrowed task scope.

---

### 4.4 Runtime Isolation, Lease PEP & Verified Teardown Plugins

#### 4.4.1 Rollback-Protected Derivation Transaction

```ts
export async function derivePersonalAgent(
  ctx: Context,
  userId: string,
  approvedPlan: ApprovedDerivationPlan,
): Promise<AgentHandle> {
  verifyPlanDigest(approvedPlan)
  await ctx.userApproval.verifyRecordedConsent(userId, approvedPlan.consentId)

  // Step 1: Persist reservation FIRST so crashes never leak unindexed orphan resources
  const reservation = await ctx.teardown.reserveInstance({
    ownerId: userId,
    blueprintId: approvedPlan.blueprint.id,
    generation: 1,
  })

  try {
    // Step 2: Provision isolated sandbox volume & network egress boundary
    const sandbox = await ctx.sandbox.provision({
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

    // Step 4: Derive isolated DSH AgentHandle via Seam 1 (named factory + scoped tool restrictions)
    const handle = await ctx.agents.create({
      factoryName: approvedPlan.factoryName ?? 'default',
      blueprintId: approvedPlan.blueprint.id,
      instanceId: reservation.instanceId,
      metadata: { leases: leases.map(l => l.id), sandboxId: sandbox.id },
    })

    // Step 5: Bind verified capabilities & healthcheck
    await ctx.contracts.bindToScope(handle.scope, approvedPlan.capabilities, leases)
    await ctx.teardown.markActive(reservation.instanceId)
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
6. **Credential Isolation:** Long-lived API keys/OAuth tokens live exclusively inside the brokered gateway (`dsh-lease-pep`), never inside sandbox env vars or files.
7. **Tool & Listener Scope Isolation:** Enforced via `@deepseek-ai/dsh-scope` (`ctx.tools.restrict()` + agent-scoped event listeners).
8. **Schedule Isolation:** Every `dsh-schedule` entry carries `(instanceId, generation)` and checks tombstone/lease liveness before firing.
9. **Event & Panel Isolation:** `dsh-task-state` channels and `client-ui-cordis` panels reject any command targeting a paused/destroyed instance.
10. **Budget & Rate-Limit Isolation:** Independent per-instance token/cost caps and per-capability RPM limits.

#### 4.4.3 CAS `Lease + generation` Revocation & Anti-TOCTOU

Inside `dsh-lease-pep` (mounted as a waterfall interceptor on `dsh-tools` `tool/before-execute`):
- Every tool call, Vault query, external egress request, and `dsh-schedule` trigger presents `(instanceId, generation)` from Seam 3.
- Revocation or teardown executes an **atomic CAS transaction**: `generation = generation + 1`, marks lease revoked / teardown state active, and persists the transition before returning.
- Any in-flight or newly dispatched call bearing an older `generation` fails closed at the PEP interceptor (target P95 ≤ 2s across gateway caches).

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
    PROVISIONING --> ACTIVE: Healthcheck passed

    ACTIVE --> ACTIVE: PARAM_UPDATE (local recompute)
    ACTIVE --> RECONFIGURING: CAPABILITY_CHANGE (approved, gen+1)
    RECONFIGURING --> ACTIVE
    ACTIVE --> PAUSED: User pauses
    PAUSED --> ACTIVE: User resumes

    ACTIVE --> TEARDOWN_PREVIEW: Teardown requested
    PAUSED --> TEARDOWN_PREVIEW: Teardown requested
    FAILED --> TEARDOWN_PREVIEW: Fault cleanup
    TEARDOWN_PREVIEW --> ACTIVE: User cancels
    TEARDOWN_PREVIEW --> TEARDOWN_APPROVED: 3-Bucket Drain Report completed
    TEARDOWN_APPROVED --> REVOKING: Freeze + CAS gen+1 + revoke leases
    REVOKING --> CLEANUP_PENDING: Enter Finalizer reconciliation
    CLEANUP_PENDING --> DRAINING: Cancel & drain in-flight tasks
    DRAINING --> CLEANING: Controller commits Bucket 1/2 + purges temp
    CLEANING --> VERIFYING: Zero-residue finalizer checks
    VERIFYING --> CLEANUP_PENDING: Residue found / retry needed
    VERIFYING --> DESTROYED: All checks pass + seal immutable tombstone
```

> **Anti-Resurrection Invariant:** If a delayed webhook, async MCP response, or `dsh-schedule` trigger arrives after `DESTROYED`, Seam 1's `AgentTombstoneGuard` rejects re-instantiation outright and routes the stray message to an isolated dead-letter audit log—never lazily reviving the dead `instanceId`.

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

#### 4.5.3 Cordis `ctx.vault` Service Contract (`@deepseek-ai/dsh-vault`)

```ts
// packages/personal/vault/src/index.ts (Three-Role Definition Seam)
import { Service, type Context } from '@deepseek-ai/cordis'

export interface VaultCatalogEntry {
  category: string
  slot: string
  sensitivity: 'public' | 'ordinary' | 'restricted' | 'sensitive'
  schemaRef: string
  recordCount: number
  // Deliberately omits record values (menu-only discovery)
}

export interface VaultReadRequest {
  instanceId: string
  generation: number
  category: string
  slots?: string[]
  purpose: string
  /** Strictly separates local reasoning read from third-party external transmission */
  egressTarget: 'local_only' | { externalDomain: string }
  singleUseGrantId?: string
}

export interface ComputePushdownRequest {
  instanceId: string
  generation: number
  predicateId: 'geo.distance_bucket' | string
  sensitiveRef: { category: string; slot: string }
  candidateInputs: unknown[]
  singleUseGrantId: string
}

export abstract class VaultService extends Service {
  static readonly name = 'vault'
  abstract listCatalog(userId: string): Promise<VaultCatalogEntry[]>
  abstract readAuthorized(userId: string, req: VaultReadRequest): Promise<PersonalRecord[]>
  abstract evaluatePushdown<TResult>(userId: string, req: ComputePushdownRequest): Promise<TResult>
  abstract commitAtTeardown(
    controllerIdentity: LifecycleControllerToken,
    userId: string,
    adjudicated: AdjudicatedBucketWrite[],
  ): Promise<VaultCommitReceipt>
}
```

#### 4.5.4 Multi-Instance Concurrency, NIST ABAC, Anti-Aggregation & Compute Pushdown

1. **Menu-Only Discovery:** Newly derived instances cannot scan the Vault; `dsh-tool-vault` exposes only `listCatalog()` (category schemas + sensitivity tags, zero values) so the agent requests explicit grants.
2. **Concurrent Write Rules (Centralized in Vault Provider):**
   - **Reads:** MVCC version snapshots guarantee consistent views within a turn.
   - **Set/Collection fields** (e.g., bookmarks, tags): Set-level CRDT merge allowed.
   - **Scalar fields** (e.g., budget cap, address): **Silent Last-Writer-Wins (LWW) is strictly prohibited**; optimistic lock (`expectedVersion`) conflicts preserve full history and surface explicit user conflict resolution.
   - **Facts & Sensitive records:** Append-only + tombstone deletion (preserving correction/erasure rights); any mutation of `sensitive` requires explicit user confirmation.
3. **NIST SP 800-162 ABAC Strict Evaluation Order (`dsh-vault-abac`):**
   - **(1) Identity & Liveness:** Verify `(userId, instanceId, generation)` against active registry and tombstone guard.
   - **(2) Explicit Deny First:** Honor denylists and recent user revocations.
   - **(3) Single & Query-Set Sensitivity (Anti-Aggregation):** Evaluate both individual fields and sliding-window query patterns—e.g., repeated seemingly benign distance queries can triangulate a user's exact home/office coordinates. Triggering aggregation thresholds forces single-use confirmation or rate-limits/blocks the sequence.
   - **(4) Atomic Single-Use Sensitive Grant:** Bound strictly to `(instanceId, recordId, fields, action, recipient, requestId, shortTtl)` via `dsh-user-approval`; marked consumed atomically on first execution (zero replay). **`local_only` read and `externalDomain` transmission are strictly separate permissions.**
   - **(5) Sensitive Compute Pushdown + Coarse-Grained Signal Return:** Instead of loading exact work coordinates into the LLM context to filter 12 apartments, `dsh-vault-compute-pushdown` evaluates the predicate inside the trusted local Vault service and returns coarse-grained sufficient signals only (`{ within_5km: true, distance_bucket: "1-2km", commute_tier: "short" }`)—preventing exact meter-level outputs (`1243.7m`) from enabling coordinate reconstruction.

---

### 4.6 Dual-Surface Sync, Trust Dashboard & Three-Bucket Teardown Ritual

#### 4.6.1 Authoritative `TaskState` & Constrained Provenance Panels

- **Zero Split-Brain (`dsh-task-state`):** Both chat turns and temporary UI panels (`client-ui-cordis`) read from and issue idempotent commands (`commandId`, `expectedRevision`) to one authoritative `TaskState` folded via `session-projection` (Seam 4). Commits broadcast AG-UI-compatible `STATE_SNAPSHOT` and RFC 6902 `STATE_DELTA` events.
- **Constrained GenUI (`dsh-ui-surface-a2ui`):** Rather than asking LLMs to emit arbitrary unverified HTML (avoiding *Against Generative UI* pitfalls), panels compose pre-vetted native React components (A2UI) or sandboxed `iframe` JSON-RPC widgets (MCP Apps, SEP-1865). The platform UI layer **forcibly renders provenance badges** (`source_name`, `collected_at`, `coverage_note`, pagination completeness, `missing_fields`) on every external aggregation card.

#### 4.6.2 Trust Control Plane Dashboard (`dsh-trust-dashboard`)

The Dashboard is a core safety valve—not a developer log console—answering four user questions in one glance:
1. **Who is alive right now?** Active instance table (Housing A, Reimbursement B, status, live token/cost usage).
2. **What permissions & commitments do they hold?** Active Vault category grants, recent revocation receipts, and all bound `dsh-schedule` jobs (*"Tomorrow 08:00 · scan new listings"*).
3. **How do I stop them instantly?** Per-instance **Pause / Teardown** and global **Emergency Stop-All**.
4. **Was cleanup actually verified?** Split residue report separating *Platform-Controlled Verified Zero Residue* from *Third-Party / External Irreversible Disclosures*.

#### 4.6.3 Three-Bucket Teardown Ritual & Five-Phase Finalizer Sequence

In `TEARDOWN_PREVIEW`—the single moment when user attention is naturally present and low-friction—`dsh-teardown-ritual` presents a **Drain Report** supporting bucket-level batch actions plus per-item overrides:

- **Bucket 1 · User Explicit Facts** *(12 bookmarked listings, 3 viewing notes)*: **Retain in Vault** by default (sensitive items still individually confirmed).
- **Bucket 2 · AI-Inferred Preferences** *("inferred preference for quiet south-facing units")*: **Not promoted by default**; user explicitly selects *Promote to `user_fact` / Discard / Keep pending*.
- **Bucket 3 · Ephemeral Runtime Cache** *(search cache, temp files, session scratch, temp panel)*: **Purge** by default; user may selectively promote individual items.

Upon user confirmation, `dsh-teardown-finalizer` drives Seam 2's five phases under Kubernetes-Finalizer-style reconciliation:
1. **`REVOKING`:** CAS `bumpGeneration()`, reject new commands, revoke all Leases & pending approvals, cancel all instance `dsh-schedule` entries.
2. **`DRAINING`:** Propagate cancellation tokens to in-flight tool/MCP calls; force-terminate sandbox after timeout; reconcile committed external state.
3. **`CLEANING`:** The **Lifecycle Controller (using its own restricted controller identity—never re-granting access to the revoked instance)** writes adjudicated Bucket 1/2 records to `ctx.vault`, then purges temp volumes, instance caches, and instance-scoped vector indices.
4. **Runtime Release:** Close `dsh-mcp-client` connections, attempt best-effort OAuth/session revocation, destroy container/microVM, unmount temporary panel, invoke Cordis scope unwinding.
5. **`VERIFYING → DESTROYED`:** Every registered finalizer verifies `running_procs = 0`, `active_leases = 0`, `scheduled_jobs = 0`, `active_subscriptions = 0`, `temp_storage = 0`, `sibling_impact = 0`. Only when all pass does the controller atomically seal the immutable `DESTROYED` tombstone. Unconfirmed third-party revocations remain honestly visible in `CLEANUP_PENDING` for `dsh-reconciler` retry or explicit disclosure.

**Honest Three-Tier Deletion Disclosure:**
1. *Guaranteed Zeroed (Platform-Controlled):* local fibers/processes, sandbox volumes, session scratch, `dsh-schedule` jobs, platform Leases, instance indices.
2. *Best-Effort with Receipt:* third-party OAuth tokens / remote sessions exposing revocation APIs.
3. *Externally Irreversible (Never Falsely Promised):* already-sent messages, submitted external forms, third-party platform logs, or external LLM provider retention per their policies.

---

## 5. Part C — Feasibility Assessment, Phased PoC Roadmap & Verification Gates

### 5.1 Pragmatic Feasibility Matrix (Grounded in DSH Today)

| Capability Area | Tier | Assessment within DeepSeek Harness |
|---|---|---|
| Base profile + multi-instance derivation + Cordis DI scoping | **A** | Ready today (`dsh-agent` + `dsh-scope` + Seam 1) |
| Registry-backed MCP/Skills + `CapabilityContract` overlay | **A** | Ready today (`dsh-mcp-client` + `dsh-skill` + metadata plugin) |
| Long-lived Vault storage + MVCC + tombstones + audit | **A** | Mature on SQLite / PostgreSQL + pgvector |
| Multi-instance isolation + CAS `generation` Lease PEP | **A / B** | `dsh-tools` interceptor + Docker/microVM sandbox; requires strict anti-TOCTOU integration tests |
| Deterministic Change Classifier + authoritative `TaskState` sync | **B** | Clean over `session-projection` (Seam 4) + `client-ui-cordis` |
| Tiered ABAC + atomic single-use grants + anti-aggregation + pushdown | **B** | ABAC/atomic grants straightforward via `dsh-user-approval`; aggregation thresholds require domain tuning |
| 3-Bucket Teardown Ritual + 5-Phase Finalizer zero-residue check | **B** | Solid engineering pattern via Seam 2 + `dsh-reconciler` |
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
| **Stage 0 (Out-of-Tree PoC)** | Validate against unmodified `deepseek-ai/deepseek-harness` via `cordis.patch.yml` | Minimal `dsh-vault-sqlite`, `dsh-lease-pep`, `dsh-teardown-ritual`, and `dsh-trust-dashboard` proving exact friction points motivating Seams 1–4 |
| **Stage A (Dual-Instance Closed Loop)** | Validate **H1 + H2 + H3 + Isolation** simultaneously | Concurrent Housing + Reimbursement instances on controlled datasets + Trust Dashboard + bidirectional `TaskState` panel + real 5-phase teardown + tombstone verification |
| **Stage B (Real External World)** | Validate imperfect APIs, schedules & live revocation | 1 real map/geo API + 1 user-imported CSV / public MCP + 1 bound `dsh-schedule` job; test missing fields, rate limits, transparent degradation, and live CAS revocation |
| **Stage C (Constrained L2/L3 Synthesis)** | Validate gap-driven safe synthesis via `cordis-host-runner` | Restricted strictly to 4 classes: custom scoring expressions, imported data normalization, comparison chart specs, local sandboxed compute over authorized data |
| **Stage D (Long-Running & Chaos Reliability)** | Multi-week schedules, crash recovery & longitudinal data hygiene | Crash-injected `dsh-reconciler` recovery, `review_after` stale-fact re-confirmation, external residue visibility |

### 5.3 Quantitative Engineering Acceptance Gates

| Metric | Initial Engineering Gate |
|---|---|
| Requirement parsing accuracy (hard constraints / soft preferences / capabilities) | ≥ 95% |
| Honest detection & disclosure of known capability gaps | ≥ 95% |
| Unauthorized cross-instance read / privilege escalation / sensitive single-use replay (test suite) | **0** *(regression gate, not formal proof)* |
| Chat ↔ temporary panel final `TaskState` consistency | **100%** |
| Platform-controlled local residue after `DESTROYED` & impact on sibling concurrent instances | **Residue 0 / Sibling Impact 0** |
| Revocation latency (user click → PEP gateway hard block) | **P95 ≤ 2 seconds** |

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
| Control Plane & DI Kernel | TypeScript / `@deepseek-ai/cordis` + Seams 1–4 in `packages/core/*` | Distributed multi-host control plane |
| Capabilities & Skills | `@deepseek-ai/dsh-mcp-client` + `@deepseek-ai/dsh-skill` + `dsh-capability-contract` | Official MCP Registry / OCI-signed contract bundles |
| Dual-Surface UI & State | `packages/client` + `client-ui-cordis` + React A2UI catalog + `session-projection` (AG-UI deltas) | Cross-client web/desktop/mobile constrained renderers |
| Sovereign Data Vault | SQLite (`better-sqlite3` / `dsh-vault-sqlite`, zero-setup local-first) | PostgreSQL + `pgvector` / Solid-compatible export |
| Leases & Credential Broker | In-process/gateway CAS Lease table (`generation`) + OS keychain / encrypted broker store | HashiCorp Vault / OIDC DPoP |
| Sandbox & Schedules | `@deepseek-ai/dsh-sandbox-policy` + Docker (default-deny egress) + `dsh-schedule-guard` | Firecracker microVM provider + Temporal durable workflows |

---

> **Closing Note:** DeepSeek Harness has already shown that *"Everything is a Plugin"* makes agent runtimes clean, inspectable, and composable. Layering four tiny lifecycle/policy seams and `@deepseek-ai/dsh-personal-bundle` on top turns that exact same Cordis superpower into something deeply human: **software capabilities you plug in like utilities and unplug with verified zero residue—while your personal data stays permanently, transparently yours.**
