# [RFC / Idea] Revocable On-Demand Personal Agents on DeepSeek Harness: Minimal Core Seams + `dsh-personal-bundle`

> **Reading time:** ~3 minutes  
> **Companion Detailed Technical RFC:** [02-rfc-architecture-en.md](./02-rfc-architecture-en.md)  
> **Chinese Version:** [01-pitch-zh.md](./01-pitch-zh.md)  
> **Target Audience:** `deepseek-ai/deepseek-harness` maintainers and Cordis plugin authors

---

## TL;DR

**DeepSeek Harness (`dsh`)** already gives us the best open-source foundation for **"Everything is a Plugin"** agent runtimes—Cordis spatiotemporal composability, reversible effects (`ctx.effect`), `AgentRegistry` + `AgentHandle.dispose()`, agent-scoped restrictions (`dsh-scope`), `dsh-user-approval`, `dsh-mcp-client`, `dsh-skill`, `dsh-schedule`, and dynamic plugin/UI loading in Creator Mode (`cordis-host-runner` / `client-ui-cordis`).

This proposal explores how `dsh` can unlock a major next-stage paradigm—**Revocable On-Demand Personal Agents** (*disposable task-specific agent instances decoupled from long-lived, user-sovereign personal data*)—**without violating DSH's "no privileged core" philosophy**:

1. **Four minimal, general-purpose core seams** in `packages/core/*` (100% backward-compatible; beneficial even for coding/enterprise workflows).
2. **A composable upper plugin family** following DSH's **Three-Role Seam Pattern** (*definition → provider → consumer*), bundled as an opt-in profile **`@deepseek-ai/dsh-personal-bundle`** layered on top of `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` via `cordis.yml` / `cordis.patch.yml`.

---

## 1. The Core Problem: Three Lifecycles That Should Never Be Entangled

Today, most personal and workspace agents entangle three fundamentally different lifecycles into one monolithic session or opaque "memory" box:

```text
Personal Sovereign Data Lifecycle (years · user-owned · category-authorized)
───────────────────────────────────────────────────────────────────────────────►

  Housing Search AgentInstance A (2 weeks)
        ├──── derive · run · temp panel · 3-bucket teardown · tombstone ────┤

  Expense Reimbursement AgentInstance B (3 days, running in parallel!)
              ├──── derive · run · isolated lease · verified teardown ────┤

  Furniture / Commute AgentInstance C (6 months later)
                                                      ├───────────────────────►
                                                      └─ reads only pre-authorized
                                                         categories from Vault
```

- **Disposable Software (a16z / Ink & Switch)** proved that AI can spin up task-specific tools and UIs on demand—*and throw them away when done*.
- **Agent Memory systems** focused on making one persistent agent "remember everything"—often silently promoting LLM hallucinations into long-term facts and blurring privacy boundaries across tasks.
- **What is still missing** is the clean runtime contract between **ephemeral, mutually isolated agent instances** and **long-lived personal sovereign data**—anchored by an explicit, verifiable **teardown ritual** and a **user-facing Trust Dashboard**.

**Why DeepSeek Harness is uniquely suited to host this:** Cordis already models *runtime side effects* as reversible (`ctx.effect`, `AgentHandle.dispose()`). Extending that exact philosophy from **in-process plugin teardown** to **multi-instance leases, verified cleanup, and user-adjudicated data disposition** is a natural architectural step—not a bolt-on hack.

---

## 2. What DSH Already Nails vs. The 4 Missing Pieces

| Dimension | What DeepSeek Harness Already Provides | What's Missing for Revocable Personal Agents |
|---|---|---|
| **Runtime & Derivation** | Cordis DI microkernel; `AgentRegistry` (`create`/`resume`), `AgentHandle.dispose()`, `dsh-subagent` (`spawn`/`fork`) | Single-shot `setFactory()` (cf. Discussion `#7245`); no **multi-blueprint parallel derivation**, no monotonic **`generation` CAS revocation**, and no **immutable tombstone** to stop delayed async/cron callbacks from resurrecting a disposed instance |
| **Tools, Capabilities & Isolation** | `dsh-tools` waterfall interceptors, `dsh-scope` (`ctx.tools.restrict`), `dsh-mcp-client`, `dsh-skill`, `dsh-sandbox-policy`, `dsh-user-approval` | No declarative **`CapabilityContract`** (provenance fields, allowed egress, `brokered_lease` so long-lived credentials never enter sandboxes), no **L0–L3 gap synthesis gate**, and no **deterministic Change Classifier** separating cheap parameter tweaks from capability changes |
| **Long-Lived Personal Data** | Append-only `dsh-session` logs, `session-projection`, dynamic context/memory injection | No **session-independent Sovereign Personal Vault** with orthogonal `record_type × category × sensitivity`, **category pre-authorization + atomic single-use sensitive consent**, **aggregation re-identification defense**, and **sensitive compute pushdown** (e.g., returning `within_5km: true` without exposing exact work coordinates to the LLM) |
| **UI Sync, Trust & Teardown** | Creator Mode (`cordis-host-runner`, `cordis-client-runner`, `client-ui-cordis`), `dsh-schedule`, deterministic `dispose()` | No **revisioned authoritative `TaskState`** keeping chat & temporary UI panels strictly in sync; no **User Trust Dashboard** (*who's alive, what leases/schedules are active, 1-click kill*); no **Three-Bucket Teardown Ritual** separating *User Facts*, *AI Inferences*, and *Ephemeral Cache* before verified zero-residue teardown |

---

## 3. Proposed Architecture at a Glance (Minimal Seams + Layered Plugin Tree)

Rather than turning `dsh` core into a heavy monolith, everything sits cleanly on DSH's existing layering model:

```mermaid
flowchart TB
    subgraph Surface["User Surface & Trust Control Plane (Browser / client-ui-cordis)"]
        Chat["Unified Chat Entry"]
        Dash["Trust Dashboard Plugin\n(Live Instances / Active Leases & Schedules / 1-Click Teardown)"]
        Panel["Constrained Declarative Panels\n(A2UI / MCP Apps + Forced Data Provenance)"]
        Ritual["3-Bucket Teardown Ritual UI\n(User Facts / AI Inferences / Cache)"]
    end

    subgraph Bundle["Opt-In Profile: @deepseek-ai/dsh-personal-bundle (Out-of-Tree / Plugin Family)"]
        CP["Control Plane Plugins\n(dsh-blueprint · dsh-change-classifier · dsh-capability-contract · dsh-gap-synthesizer)"]
        RT["Isolation & Teardown Plugins\n(dsh-lease-pep · dsh-teardown-finalizer · dsh-reconciler · dsh-schedule-guard)"]
        SYNC["Dual-Surface Sync Plugin\n(dsh-task-state over session-projection)"]
        DP["Personal Data Plane Plugins\n(dsh-vault · dsh-vault-abac · dsh-vault-compute-pushdown)"]
    end

    subgraph Seams["4 Minimal Non-Breaking Seams in packages/core/*"]
        S1["Seam 1 · dsh-agent:\nNamed Factories + instance generation + tombstone guard"]
        S2["Seam 2 · dsh-agent:\nMulti-phase dispose() finalizer waterfall hooks"]
        S3["Seam 3 · dsh-tools & dsh-scope:\n(instanceId, generation) + Contract metadata on tool context"]
        S4["Seam 4 · dsh-session:\nRevisioned authoritative TaskState command/projection seam"]
    end

    subgraph Base["Existing DeepSeek Harness Foundation (@deepseek-ai/dsh-base + @deepseek-ai/cordis)"]
        Cordis["Cordis Microkernel (DI · Context · Reversible ctx.effect)"]
        Core["dsh-agent · dsh-scope · dsh-tools · dsh-session · dsh-user-approval"]
        Eco["dsh-mcp-client · dsh-skill · dsh-sandbox-policy · dsh-schedule · extensions/*"]
    end

    Surface <--> Bundle
    Bundle --> Seams
    Seams --> Base
```

---

## 4. Concrete Walkthrough: Parallel Instances & The Three-Bucket Teardown Ritual

Imagine a user says: *"Help me find a quiet, bright apartment under 5,000 CNY within 5 km of my office—and while we're at it, organize my expense receipts this month."*

1. **Parallel Isolated Derivation**: The deterministic **Change Classifier** routes the two goals into two isolated `AgentInstance`s derived from the read-only base profile—**Housing Instance A** (`inst-housing-001, gen=1`) and **Reimbursement Instance B** (`inst-expense-002, gen=1`). Separate scopes (`dsh-scope`), separate tool leases, separate temporary panels, separate budgets.
2. **Tiered Sovereign Data Authorization + Compute Pushdown**:
   - Instance A reads `housing.basic_preferences` via **category pre-authorization** (low friction).
   - Computing "within 5 km of work address" touches `sensitive.work_location`. Instead of dumping raw GPS coordinates into the LLM context, `dsh-user-approval` requests an **atomic single-use consent** and **pushes the distance calculation into the local Vault compute service**, returning only coarse-grained signals (`within_5km: true, distance_bucket: "1-2km"`)—also enforcing query-set rate/aggregation rules against triangulation.
3. **Dual-Surface Sync (`TaskState`)**: The user filters/bookmarks apartments in a temporary constrained panel (`client-ui-cordis` + A2UI with forced source/timestamp/missing-field provenance badges) and tweaks *"drop budget to 4,500"* in chat. Both mutate the same optimistic-locked `TaskState` (`revision` + `commandId`) without rebuilding the agent.
4. **Three-Bucket Teardown Ritual + Verified Zero Residue**:
   Two weeks later, the user clicks **Teardown** on Housing Instance A in the **Trust Dashboard**. Instead of silent `dispose()`, the user sees a 10-second **Drain Report**:
   - **Bucket 1 — User Explicit Facts** *(12 bookmarked listings, 3 viewing notes)*: **Retain in Vault** by default (sensitive facts still individually confirmed).
   - **Bucket 2 — AI-Inferred Preferences** *("prefers quiet south-facing units")*: **Never silently promoted**—user explicitly chooses *Accept / Reject / Defer*.
   - **Bucket 3 — Ephemeral Runtime Cache** *(search scratch, session buffer, temp panel)*: **Purge** by default.
   - Upon approval: `generation` increments atomically via CAS (revoking all leases within P95 ≤ 2s), `dsh-schedule` commitments cancel, in-flight tasks drain, the Lifecycle Controller commits only approved Bucket 1/2 items, the **Finalizer Reconciler** verifies zero local residue (and honestly reports any irreversible external side effects), and writes an immutable **`DESTROYED` tombstone**. Instance B (Reimbursement) is completely unaffected.

---

## 5. What We Are Asking From DSH Core (Minimal Surface Area)

We intentionally keep core asks tiny, generic, and 100% opt-in—zero personal-vault or UI bloat in `packages/core/*`:

| # | Package | Proposed Seam | Why It Helps *All* DSH Users (Not Just This Proposal) |
|---|---|---|---|
| **1** | `packages/core/agent` | **Multi-factory / Blueprint registry + `generation` counter + `tombstone` check** | Directly aligns with runtime engine switching (cf. Discussion `#7245`) and prevents stale callbacks from resuming dead sessions |
| **2** | `packages/core/agent` | **Optional multi-phase `dispose()` waterfall hooks** (`before-dispose` → `revoking` → `draining` → `verifying` → `disposed`) | Lets any external sandbox, MCP server, or scheduler verify async cleanup instead of assuming synchronous teardown |
| **3** | `packages/core/tools` & `scope` | **Execution metadata carrier** (`instanceId`, `generation`, optional tool `contract` tags) | Enables zero-trust PEP interceptors, brokered credentials, and per-instance budget/egress guards without forking `dsh-tools` |
| **4** | `packages/core/session` | **Revisioned state projection command seam** (`expectedRevision`, `commandId`) | Lets any `client-ui-cordis` panel share optimistic-locked structured state with the model loop via `session-projection` |

Everything else—Vault storage, ABAC, compute pushdown, Change Classifier, Capability Contracts, L0–L3 gap synthesis, Trust Dashboard, and Three-Bucket Teardown UI—lives **100% outside core** as composable Cordis plugins in `@deepseek-ai/dsh-personal-bundle`.

---

## 6. Honest Boundaries & Engineering Red Lines

We explicitly reject hand-wavy "magic agent" claims:
- **No false isolation promises:** On a shared LLM backend, we promise tool/data/context/sandbox isolation—never "model-level physical isolation" unless backed by dedicated inference.
- **No self-authorized agents:** Cross-category and sensitive grants must be mediated by the user via `dsh-user-approval` / Trust Dashboard.
- **No silent inference pollution:** AI inferences stay in Bucket 2 until explicitly promoted by the user.
- **No magic external erasure:** Teardown verification strictly separates *platform-controlled zero residue*, *best-effort OAuth/session revocation*, and *irreversible external side effects*.
- **No scraping miracles:** Missing commercial data sources (closed portals, proprietary VR) degrade transparently rather than fabricating completeness.

---

## 7. Phased Validation Plan (Starting Out-of-Tree First!)

We are **not** asking maintainers to absorb a massive PR upfront. Our concrete path:

1. **Phase 0 (Out-of-Tree PoC on current `dsh`)**: Build a minimal dual-instance prototype (*Housing + Reimbursement* on synthetic/controlled data) using `cordis.patch.yml`, `dsh-scope`, `dsh-user-approval`, and `client-ui-cordis` to prove the Trust Dashboard + 3-Bucket Teardown + Vault ABAC loop, and identify exact friction points against current `packages/core/*`.
2. **Phase 1 (RFC & Small Core Seam PRs)**: Open focused, standalone PRs for Seams 1–4 with unit + chaos-teardown tests.
3. **Phase 2 (`dsh-personal-bundle` Community Profile)**: Package the 5 plugin groups with real external MCP/map connectors, L2 constrained rule/UI synthesis, and public benchmark harnesses.

---

## 8. Questions for DeepSeek Harness Maintainers

1. **Core Seam Alignment:** Does evolving `AgentRegistry` toward named/parameterized factories + `generation` tombstones align with your roadmap (e.g., around Discussion `#7245`), or would you prefer that orchestration layer to stay completely above `dsh-agent`?
2. **Async Teardown Finalizers:** Are you open to an optional multi-phase `dispose()` waterfall hook in `dsh-agent` so plugins owning external sandboxes, leases, or `dsh-schedule` jobs can participate in verified cleanup?
3. **Dynamic UI State Sync:** For `client-ui-cordis` / `cordis-client-runner`, is `session-projection` the intended canonical seam for bidirectional structured UI state (`TaskState`), or is there a newer host↔client state protocol planned?
4. **Sovereign Data Abstraction:** Would a minimal three-role `dsh-vault` convention seam interest the official ecosystem, or is it better incubated entirely as a third-party Cordis plugin package first?

👉 **For full TypeScript service interfaces, Cordis plugin dependency graphs, `cordis.patch.yml` profile specs, state machines, ABAC/Vault schemas, and chaos-teardown test criteria, see the Detailed Technical RFC: [02-rfc-architecture-en.md](./02-rfc-architecture-en.md).**
