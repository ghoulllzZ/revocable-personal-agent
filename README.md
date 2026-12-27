# Revocable On-Demand Personal Agent Platform & DeepSeek Harness RFC

[![Spike CI](https://github.com/ghoulllzZ/revocable-personal-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/ghoulllzZ/revocable-personal-agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Status: Draft RFC + Stage-0a Simulation](https://img.shields.io/badge/Status-Draft_RFC_%2B_Stage--0a_Simulation-blue.svg)](#1-stage-0a-contract-level-simulation-spike)

> **Disposable, mutually isolated personal agent instances × long-lived user-sovereign data × verifiable three-bucket teardown — explored as minimal generic core seams + out-of-tree community Cordis plugins (`dsh-personal-bundle`) targeting [`deepseek-ai/deepseek-harness@9e7a095`](https://github.com/deepseek-ai/deepseek-harness/commit/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b).**

> **For English / international maintainers:** Start directly with [`spike/`](./spike/README.md) and [`docs/deepseek-harness-proposal/`](./docs/deepseek-harness-proposal/README.md) (English-first & bilingual). The foundational research notes under `docs/01–03` are written in Chinese.

---

## Quick Navigation / 快速导航

### 1. Stage-0a Contract-Level Simulation (`spike/`)

> **Integration status:** Stage-0a (zero-dependency local contract-level simulation) is complete (`12` passing tests + strict `tsc --noEmit`). **Stage-0b (live out-of-tree plugin integration against a real DeepSeek Harness checkout) is in progress.**

A zero-runtime-dependency TypeScript contract-level simulation modeled against `deepseek-ai/deepseek-harness@9e7a095` interfaces (`AgentSetup`, `tools/pre-execute`, turn-bound `ctx.approval`, `- insert:` `cordis.patch.yml`), locally exercising dual-instance isolation, CAS `generation` revocation, concurrent single-use Vault pushdown, crash-recoverable `CLEANUP_PENDING` reconciliation, anti-resurrection tombstones, and optimistic-locked `TaskState` conflicts:

```bash
cd spike
node --test tests/spike.test.ts   # Zero-install on Node 22.18+ / Node 24+
npm install && npm run typecheck  # Strict tsc --noEmit verification
```

See [`spike/README.md`](./spike/README.md) and [`spike/cordis.patch.example.yml`](./spike/cordis.patch.example.yml).

### 2. DeepSeek Harness Proposal & Technical RFC (`docs/deepseek-harness-proposal/`)

| Document | Description | English | 中文 |
|---|---|---|---|
| **Proposal Hub** | Overview, upstream `9e7a095` alignment, and submission guide | [README.md](./docs/deepseek-harness-proposal/README.md) | [README.md](./docs/deepseek-harness-proposal/README.md) |
| **Concise Pitch (~2 min)** | Draft GitHub Discussion opener (with permanent absolute URLs): source-checked `9e7a095` runtime friction, Stage-0a simulation link, dual-instance walkthrough, minimal generic core asks (starting with `#7245` + async `dispose()` hooks), and 3 focused maintainer questions | [01-pitch-en.md](./docs/deepseek-harness-proposal/01-pitch-en.md) | [01-pitch-zh.md](./docs/deepseek-harness-proposal/01-pitch-zh.md) |
| **Detailed Technical RFC** | Full engineering specification modeled against `deepseek-ai/deepseek-harness@9e7a095` source (`AgentRegistry` / `AgentSetup`, `tools/pre-execute`, `ctx.approval`, `ctx.sessions`, `ctx.sessionProjections`, `@deepseek-ai/dsh-api-gateway`, `- insert:` `cordis.patch.yml`): minimal generic seams, 5 composable community plugin domains, crash-recoverable state machine, hardened Vault/ABAC/pushdown, and phased validation gates | [02-rfc-architecture-en.md](./docs/deepseek-harness-proposal/02-rfc-architecture-en.md) | [02-rfc-architecture-zh.md](./docs/deepseek-harness-proposal/02-rfc-architecture-zh.md) |

### 3. Foundational Research & Prior-Art Notes (`docs/`, Chinese)

| Document | Scope |
|---|---|
| [01-prior-art-landscape.md](./docs/01-prior-art-landscape.md) | Landscape survey across dynamic agent factories/registries, malleable/disposable software, generative UI protocols, sandboxed runtimes, and personal data sovereignty |
| [02-feasibility-and-architecture.md](./docs/02-feasibility-and-architecture.md) | Baseline three-plane architecture, feasibility matrix (A/B/C/D), five architectural red lines, and validation hypotheses |
| [03-prior-art-deep-digest.md](./docs/03-prior-art-deep-digest.md) | Technical digest of 20+ representative papers, frameworks, and protocols informing this architecture |

---

## Core Idea in Three Sentences

1. **Separate three lifecycles that are currently entangled:** *read-only reusable blueprints* (`AgentBlueprint`), *ephemeral mutually isolated task instances* (`AgentInstance` with CAS `(instanceId, generation)` leases and immutable tombstones), and *long-lived user-sovereign personal records* (`PersonalRecord` Vault).
2. **Respect DeepSeek Harness's "no privileged core" philosophy:** start out-of-tree using existing `9e7a095` primitives (`AgentSetup`, `dsh-scope`, `tools/pre-execute`, `sessionProjections`, `dsh-api-gateway`), propose strictly domain-agnostic core hooks where real friction appears, and incubate all upper personal-agent capabilities as community plugins (`dsh-community-personal-*`, proposed profile `dsh-personal-bundle`).
3. **Make revocation and trust verifiable, not promised in prompts:** anchor permanent teardown in an out-of-band **Three-Bucket Drain Report** (*User Facts* / *AI Inferences never silently promoted* / *Ephemeral Cache*), a user-facing **Trust Control Plane Dashboard** over `dsh-api-gateway` RPC, and persisted crash-recoverable Finalizer verification.

## License

MIT (see [`LICENSE`](LICENSE), matching `deepseek-ai/deepseek-harness`).
