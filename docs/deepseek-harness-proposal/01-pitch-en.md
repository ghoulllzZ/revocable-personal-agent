# [Discussion / Idea] Two Narrow `dsh-agent` Lifecycle Seams Observed While Building an Out-of-Tree Plugin (`0.4.0-rc.1`)

> - **Live-Tested DSH Baseline:** [`deepseek-ai/deepseek-harness@a27af8b2`](https://github.com/deepseek-ai/deepseek-harness/commit/a27af8b2726eccfcbdbffc1c79b5100248bb81bc) (`0.4.0-rc.1`)
> - **Live Out-of-Tree Integration Tests (7 passing on real `0.4.0-rc.1`):** https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/integration/dsh-stage0b
> - Run `pnpm run build:native-system` in the pinned DSH checkout before testing. Windows skips the build. Linux and macOS require Node-API headers and `cc` (`musl-gcc` on musl) for POSIX `flock`.
> - **Background & Full Optional RFC (EN / ZH):** [02-rfc-architecture-en.md](https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-en.md) · [02-rfc-architecture-zh.md](https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-zh.md) · [Stage-0a local simulation](https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/spike)

---

## Context (Brief Background)

We are building an **out-of-tree Cordis plugin** (`RevocablePersonalPlugin`) for disposable, mutually isolated agent instances that can be revoked and permanently torn down without disturbing sibling instances (background motivation: personal-agent Vault/ABAC/teardown workflows, all kept 100% outside `packages/core/*` — see the linked RFC if curious).

We wired the plugin directly against an unmodified checkout of **`deepseek-harness@a27af8b2` (`0.4.0-rc.1`)** (real `Context`, `AgentRegistry`, `AgentLoop`, `ToolRuntime`, `JsonlSessionPersistence`, and `WorkspaceRegistry`). Almost everything works cleanly out-of-tree today:

- **Works out-of-tree today (`01-dual-instance-isolation.spec.ts`, `02-cas-revocation-pep.spec.ts`):** Pre-publication `AgentSetup` + `agentCtx.tools.restrict({ allow })` isolates sibling instances before `agent/created` fires; scoped `agentCtx.on('tools/pre-execute', ...)` and `agentCtx.on('tools/execute', ...)` enforce dynamic per-tool revocation, emergency freeze, and mid-flight anti-TOCTOU cancellation on real `ToolRuntime`.
- **Works out-of-tree on `0.4.0-rc.1` (`03-teardown-workspace-and-upstream-friction.spec.ts`):** When permanent deletion goes through `WorkspaceRegistry.deleteSession()`, `0.4.0-rc.1`'s `workspace/session-stop` already awaits our plugin's async external cleanup (bounded by `deleteReleaseTimeoutMs`), and `workspace/session-deleted` lets us seal a persisted tombstone while sibling instances stay untouched.

---

## Two Narrow Core Frictions Reproduced Live on `a27af8b2`

Our live test suite (`03-teardown-workspace-and-upstream-friction.spec.ts`) reproduces two remaining generic gaps in `@deepseek-ai/dsh-agent` (relevant to any plugin managing sandboxes, subagents, schedules, or retired sessions):

| # | Observed Behavior on Unmodified `a27af8b2` | Why It Matters | Minimal Domain-Agnostic Ask |
|---|---|---|---|
| **1** | `0.4.0-rc.1` cleanly narrowed persisted restore to `ctx.agents.resume({ resumeSessionId })` (rejecting legacy `createFromData(..., { mode: 'restore' })`). However, `AgentRegistry.resume()` has **no pre-activation admission hook**: if session storage still retains a log (backup restore, lagging storage GC, or another caller invoking `ctx.agents.resume()` directly), a session already marked permanently retired by an out-of-tree plugin is revived as a live `Agent`. *(Related to single-shot `setFactory()` in [Discussion `#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245).)* | Delayed callbacks, UI retries, or secondary plugins calling `ctx.agents.resume()` can inadvertently resurrect a retired session without going through the lifecycle plugin's wrapper. | Optional opt-in pre-activation admission guard on `AgentRegistry` (e.g., `registerAdmissionGuard((req) => void \| Promise<void>)` checked before `resume()` / `create()` publishes), carrying zero domain types in core. |
| **2** | While `WorkspaceRegistry.deleteSession()` awaits `workspace/session-stop`, **direct `AgentHandle.dispose()`** still fires `agent/disposed` as fire-and-forget `emit` (`AgentRegistry.emitDisposed`), resolving *before* async cleanup listeners settle (and `installTurnArchiveAdmission`'s `workspace/session-stop` cancels turns without awaiting settlement). | Callers or hosts that dispose an `AgentHandle` directly (without `WorkspaceRegistry.deleteSession()`) cannot await async external cleanup (sandboxes, remote MCP sessions, leases) before `handle.dispose()` returns. | Either clarify that `WorkspaceRegistry.deleteSession()` / `workspace/session-stop` is the sole intended awaited teardown boundary, **or** add an optional opt-in awaited disposal hook on `dsh-agent` (`{ agent, reason?, metadata? }`). |

---

## Two Questions for Maintainers

1. **Admission guard on `ctx.agents.resume()` (`dsh-agent`)**: Would you welcome a small, opt-in pre-activation admission hook in `@deepseek-ai/dsh-agent` so out-of-tree lifecycle/tombstone plugins can block `resume()` consistently (and how does this relate to multi-factory discussions in [`#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245))?
2. **Awaited disposal boundary (`dsh-agent` vs. `dsh-workspace`)**: Now that `0.4.0-rc.1` ships `WorkspaceRegistry.deleteSession()` with awaited `workspace/session-stop`, is `dsh-workspace` intended to be the canonical awaited cleanup boundary, or is an opt-in awaited hook on direct `AgentHandle.dispose()` also desirable?

Happy to keep everything else out-of-tree and open a single small, focused PR for whichever seam (if any) fits the roadmap. Reproducible 7-test live suite: https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/integration/dsh-stage0b.
