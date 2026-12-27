# Revocable On-Demand Personal Agents on DeepSeek Harness (`dsh-personal-bundle`)

> - **Bilingual Architecture Proposal, Technical RFC Pack & Live Out-of-Tree Plugin Evidence**
> - **Stage-0b live integration** tested against unmodified [`deepseek-ai/deepseek-harness@a27af8b2`](https://github.com/deepseek-ai/deepseek-harness/commit/a27af8b2726eccfcbdbffc1c79b5100248bb81bc) (`0.4.0-rc.1`, 10 passing Vitest tests (7 core integration + 3 hardening) in [`integration/dsh-stage0b/`](../../integration/dsh-stage0b/README.md)).
> - Run `pnpm run build:native-system` in the pinned DSH checkout before testing. Windows skips the build. Linux and macOS require Node-API headers and `cc` (`musl-gcc` on musl) for POSIX `flock`.
> - **Stage-0a local simulation** (`spike/`, 12 passing zero-dependency tests) & full background RFC (`02-rfc-architecture-*.md`) originally modeled against [`9e7a095`](https://github.com/deepseek-ai/deepseek-harness/commit/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b).

---

## Document Map / 文档导航

| Artifact | Audience & Purpose | English | 中文 |
|---|---|---|---|
| **0b. Stage-0b Live DSH Integration** | Real out-of-tree Cordis plugin (`RevocablePersonalPlugin`) running against unmodified `deepseek-harness@a27af8b2` (`0.4.0-rc.1`): 5 tests proving isolation, CAS revocation, anti-TOCTOU, and `WorkspaceRegistry.deleteSession()` integration + 2 tests reproducing `resume()` resurrection and fire-and-forget `handle.dispose()` + 3 tests covering ledger integrity and operation ID eviction. | [`integration/dsh-stage0b/README.md`](../../integration/dsh-stage0b/README.md) | [`integration/dsh-stage0b/README.md`](../../integration/dsh-stage0b/README.md) |
| **0a. Stage-0a Local Contract Simulation** | Runnable zero-dependency local TypeScript contract simulation (`node --test` + strict `tsc --noEmit`, 12 tests) exercising extended Vault/Finalizer/TaskState invariants without a DSH checkout. | [`spike/README.md`](../../spike/README.md) | [`spike/README.md`](../../spike/README.md) |
| **1. Short Discussion Post** (~2 min read) | Focused GitHub Discussion opener anchored on live `0.4.0-rc.1` (`a27af8b2`) evidence: acknowledges `WorkspaceRegistry.deleteSession()` / `workspace/session-stop`, presents only the 2 remaining generic `dsh-agent` seams, keeps Vault/teardown product context as background links, and asks 2 concise maintainer questions. | [01-pitch-en.md](./01-pitch-en.md) | [01-pitch-zh.md](./01-pitch-zh.md) |
| **2. Background Technical RFC & Plugin Spec** | Full architecture specification (originally modeled against `9e7a095`): domain-agnostic core seams, 5 composable community plugin domains (`dsh-community-personal-*`), crash-recoverable state machine, hardened Vault/ABAC/pushdown, and phased validation gates. | [02-rfc-architecture-en.md](./02-rfc-architecture-en.md) | [02-rfc-architecture-zh.md](./02-rfc-architecture-zh.md) |

---

## Key Upstream Evolution Discovered in Stage-0b (`9e7a095` → `0.4.0-rc.1` @ `a27af8b2`)

1. **`WorkspaceRegistry.deleteSession()` now ships awaited `workspace/session-stop` + `workspace/session-deleted`**: Our out-of-tree plugin hooks directly into `workspace/session-stop` to revoke leases, dispose handles, and await async external cleanup before `deleteSession()` completes.
2. **`createFromData(data, { mode: 'restore' })` was removed (`AGENT_INVALID_OPTIONS`)**: Persisted session restore now funnels solely through `ctx.agents.resume({ resumeSessionId })`, narrowing Seam 1's surface area.
3. **`tools/pre-execute` executes before `tools.restrict` masks unknown tools**: An out-of-tree PEP should track explicit dynamic `revokedTools` rather than duplicating `allowedTools`, preserving both instance-local scoped tools and zero-existence-leak `"unknown tool"` errors.

---

## GitHub Discussion Submission Checklist / 投递核对清单

1. **Push updates to `origin/main` first, then verify these permanent public URLs return HTTP 200 (and Spike CI is green) before posting to Discussions**:
   - Stage-0b Live Integration Suite: https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/integration/dsh-stage0b
   - Stage-0a Local Contract Simulation: https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/spike
   - Background RFC (EN): https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-en.md
2. **Post to [`deepseek-ai/deepseek-harness` Discussions](https://github.com/deepseek-ai/deepseek-harness/discussions)** (under *Ideas*):
   - Copy the body of [01-pitch-en.md](./01-pitch-en.md) directly—keep the opening post strictly on the 2 narrow generic `dsh-agent` seams and 2 maintainer questions.
3. **Upstream PRs (only if welcomed)**: Open one small, standalone PR per seam (`resume()` admission guard or opt-in awaited `dispose()` hook) against `master`.
