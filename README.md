# Revocable On-Demand Personal Agent Platform & DeepSeek Harness RFC (`dsh-personal-bundle`)

> **Disposable, mutually isolated personal agent instances × long-lived user-sovereign data × verifiable three-bucket teardown — designed as minimal core seams + composable Cordis plugins on top of [`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness).**

---

## Quick Navigation / 快速导航

### 1. DeepSeek Harness Proposal & Technical RFC (`docs/deepseek-harness-proposal/`)

| Document | Description | English | 中文 |
|---|---|---|---|
| **Proposal Hub** | Overview and submission guide | [README.md](./docs/deepseek-harness-proposal/README.md) | [README.md](./docs/deepseek-harness-proposal/README.md) |
| **Concise Pitch (~3 min)** | Executive proposal & GitHub Discussion post: gap analysis, layered Cordis architecture diagram, dual-instance walkthrough, 4 minimal core seams, and open maintainer questions | [01-pitch-en.md](./docs/deepseek-harness-proposal/01-pitch-en.md) | [01-pitch-zh.md](./docs/deepseek-harness-proposal/01-pitch-zh.md) |
| **Detailed Technical RFC** | Full engineering specification aligned with `deepseek-ai/deepseek-harness` (`@deepseek-ai/cordis`, `dsh-agent`, `dsh-scope`, `dsh-tools`, `dsh-session`, `dsh-user-approval`, `dsh-mcp-client`, `dsh-skill`, `dsh-schedule`, `extensions/*`): TypeScript seams, 17-plugin Three-Role matrix, `cordis.patch.yml`, state machines, Vault/ABAC/compute pushdown, and phased PoC & chaos validation plan | [02-rfc-architecture-en.md](./docs/deepseek-harness-proposal/02-rfc-architecture-en.md) | [02-rfc-architecture-zh.md](./docs/deepseek-harness-proposal/02-rfc-architecture-zh.md) |

### 2. Foundational Architecture & Prior-Art Research (`docs/`)

| Document | Scope |
|---|---|
| [01-prior-art-landscape.md](./docs/01-prior-art-landscape.md) | Landscape survey across dynamic agent factories/registries, malleable/disposable software, generative UI protocols, sandboxed runtimes, and personal data sovereignty |
| [02-feasibility-and-architecture.md](./docs/02-feasibility-and-architecture.md) | Baseline three-plane architecture, feasibility matrix (A/B/C/D), five architectural red lines, and validation hypotheses |
| [03-prior-art-deep-digest.md](./docs/03-prior-art-deep-digest.md) | Deep technical digest of 20+ representative papers, frameworks, and protocols informing this design |

---

## Core Idea in Three Sentences

1. **Separate three lifecycles that are currently entangled:** *read-only reusable blueprints* (`AgentBlueprint`), *ephemeral mutually isolated task instances* (`AgentInstance` with `(instanceId, generation)` Leases and immutable tombstones), and *long-lived user-sovereign personal records* (`PersonalRecord` Vault).
2. **Respect DeepSeek Harness's "no privileged core" philosophy:** propose only **4 minimal, strictly backward-compatible core seams** in `packages/core/*`, while building all higher-level capabilities as composable Cordis plugins (`@deepseek-ai/dsh-personal-bundle`) layered via `cordis.patch.yml`.
3. **Make revocation and trust verifiable, not promised in prompts:** anchor every teardown in an explicit **Three-Bucket Drain Report** (*User Facts* / *AI Inferences never silently promoted* / *Ephemeral Cache*), a user-facing **Trust Control Plane Dashboard**, and five-phase Finalizer zero-residue verification.
