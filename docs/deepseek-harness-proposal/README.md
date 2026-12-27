# Revocable On-Demand Personal Agents on DeepSeek Harness (`dsh-personal-bundle`)

> - **Bilingual Architecture Proposal & Technical RFC Pack**
> - Modeled against [`deepseek-ai/deepseek-harness@9e7a095`](https://github.com/deepseek-ai/deepseek-harness/commit/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b) source contracts and paired with a Stage-0a local contract-level TypeScript simulation ([`spike/`](../../spike/README.md)). **Stage-0b live integration against a real `deepseek-harness` checkout is in progress.**

---

## Document Map / 文档导航

| Document | Audience & Purpose | English | 中文 |
|---|---|---|---|
| **0. Stage-0a Contract-Level Simulation** | Runnable zero-dependency local TypeScript contract simulation (`node --test` + strict `tsc --noEmit`) exercising pre-publication `AgentSetup` isolation, CAS revocation, atomic single-use Vault pushdown, crash recovery, and DSH `- insert:` patch format (Stage-0b live DSH checkout integration in progress). | [`spike/README.md`](../../spike/README.md) | [`spike/README.md`](../../spike/README.md) |
| **1. Concise Pitch / Discussion Post** (~2 min read) | Draft GitHub Discussion opener (permanent absolute URLs already filled in): source-checked `9e7a095` runtime friction, Stage-0a simulation link, dual-instance walkthrough, minimal generic core asks (leading with `#7245` + awaited `dispose()` hooks), and 3 low-friction maintainer questions. | [01-pitch-en.md](./01-pitch-en.md) | [01-pitch-zh.md](./01-pitch-zh.md) |
| **2. Detailed Technical RFC & Plugin Spec** | Full engineering specification modeled against `deepseek-ai/deepseek-harness@9e7a095` contracts (`AgentRegistry`, `AgentSetup`, `tools/pre-execute`, `ctx.approval`, `ctx.sessions`, `ctx.sessionProjections`, `@deepseek-ai/dsh-api-gateway`, `- insert:` `cordis.patch.yml`): domain-agnostic core seams, 5 composable community plugin domains (`dsh-community-personal-*`), hardened state machine, Vault/ABAC/pushdown, and phased validation gates. | [02-rfc-architecture-en.md](./02-rfc-architecture-en.md) | [02-rfc-architecture-zh.md](./02-rfc-architecture-zh.md) |

---

## Core Design Strategy at a Glance

- **Respects DSH's "No Privileged Core" Philosophy:** Keeps all personal-vault, three-bucket teardown, and L0–L3 contract concepts 100% out of `packages/core/*`. Proposes only narrow, domain-agnostic lifecycle/context seams (starting with `#7245`-aligned factory/tombstone hooks and awaited `dispose()` finalizers; deferring optional tool/session seams until an in-DSH prototype proves existing primitives insufficient).
- **Neutral Community Namespace:** Official DSH packages stay under `@deepseek-ai/dsh-*`; all proposed unbuilt community plugins use `dsh-community-personal-*` (proposed profile `dsh-personal-bundle`) layered via `- insert:` patches in `cordis.patch.yml`.
- **Evidence First:** Ships with a Stage-0a local contract-level simulation ([`spike/`](../../spike/README.md)) exercising the invariants locally while Stage-0b live integration against a real `deepseek-harness` checkout is built before requesting any upstream core PRs.

---

## GitHub Discussion Submission Checklist / 投递核对清单

1. **Push updates to `origin/main` first, then verify these permanent public URLs return HTTP 200 (and the Spike CI badge turns green) before posting to Discussions**:
   - Detailed RFC (EN): https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-en.md
   - Detailed RFC (ZH): https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-zh.md
   - Executable Stage-0 Spike: https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/spike
2. **Post to [`deepseek-ai/deepseek-harness` Discussions](https://github.com/deepseek-ai/deepseek-harness/discussions)** (under *Ideas* or *Architecture / RFC*):
   - Copy the body of [01-pitch-en.md](./01-pitch-en.md) directly — all RFC, Spike, Discussion [`#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245), and `9e7a095` source links are already absolute GitHub URLs.
   - Keep the 3 closing questions focused on concrete core-seam trade-offs rather than asking for approval of the whole community bundle.
3. **Iterate on real DSH integration**: Once maintainers indicate which lifecycle hook (tombstone admission on `resume`/`createFromData`, or awaited `dispose()` finalizer) fits their roadmap, wire the Stage-0 spike directly against a pinned `deepseek-harness` checkout and open one small, focused PR per seam.
