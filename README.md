# Revocable On-Demand Personal Agent Platform & DeepSeek Harness RFC

[![CI](https://github.com/ghoulllzZ/revocable-personal-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/ghoulllzZ/revocable-personal-agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Status: Stage-0b Live on DSH 0.4.0-rc.1](https://img.shields.io/badge/Status-Stage--0b_Live_on_DSH_0.4.0--rc.1-brightgreen.svg)](#1-stage-0b-live-out-of-tree-integration-on-real-deepseek-harness-integrationdsh-stage0b)

> **Disposable, mutually isolated personal agent instances × long-lived user-sovereign data × verifiable three-bucket teardown — explored as an out-of-tree Cordis plugin (`dsh-community-personal-*`) targeting [`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness) (live-tested on `0.4.0-rc.1` @ `a27af8b2`).**

> **For English / international maintainers:** Start with [`integration/dsh-stage0b/`](./integration/dsh-stage0b/README.md) (live tests on unmodified `deepseek-harness@a27af8b2`) and [`docs/deepseek-harness-proposal/01-pitch-en.md`](./docs/deepseek-harness-proposal/01-pitch-en.md) (short Discussion focusing strictly on 2 generic `dsh-agent` seams). The foundational research notes under `docs/01–03` are written in Chinese.

---

## Quick Navigation / 快速导航

### 1. Stage-0b: Live Out-of-Tree Integration on Real DeepSeek Harness (`integration/dsh-stage0b/`)

> **Live integration status:** **10 passing Vitest tests (7 core integration + 3 hardening)** executed directly against an unmodified checkout of [`deepseek-ai/deepseek-harness@a27af8b2`](https://github.com/deepseek-ai/deepseek-harness/commit/a27af8b2726eccfcbdbffc1c79b5100248bb81bc) (`0.4.0-rc.1`)—mounting real `@deepseek-ai/cordis`, `@deepseek-ai/dsh-agent`, `@deepseek-ai/dsh-agent-loop`, `@deepseek-ai/dsh-tools`, `@deepseek-ai/dsh-session-persistence-jsonl`, and `@deepseek-ai/dsh-workspace`:

- **Works out-of-tree today (5 passing tests):** Pre-publication `AgentSetup` dual-instance isolation (`tools.restrict`), instance-local scoped tool privacy, fine-grained CAS `revokeTool` & `emergencyFreeze` on real `tools/pre-execute` + `tools/execute` (including mid-flight anti-TOCTOU cancellation), and awaited async cleanup + cross-restart tombstone sealing via `0.4.0-rc.1`'s `WorkspaceRegistry.deleteSession()` (`workspace/session-stop` / `workspace/session-deleted`).
- **Empirically reproduced upstream core frictions (2 passing repro tests):** ① unmodified `ctx.agents.resume()` revives a tombstoned session when storage retains the JSONL log; ② direct `AgentHandle.dispose()` resolves before async `agent/disposed` cleanup settles.
- **Plugin hardening (3 passing tests)** covers atomic ledger replacement, rejection of malformed ledgers and FIFO eviction of operation IDs.

Follow the [Stage-0b quickstart](./integration/dsh-stage0b/README.md#quickstart) for the filtered install. Run `pnpm run build:native-system` in the pinned DSH checkout before testing. Windows skips the build. Linux and macOS require Node-API headers and `cc` (`musl-gcc` on musl) for POSIX `flock`.

```powershell
# Run against a local deepseek-harness@a27af8b2 checkout (see integration/dsh-stage0b/README.md):
$env:DSH_CHECKOUT="<path-to-deepseek-harness>"; node integration/dsh-stage0b/run-against-dsh.mjs
```

### 2. Stage-0a: Zero-Dependency Local Contract-Level Simulation (`spike/`)

> **Simulation scope:** Runs locally with zero DSH checkout required (`12` passing `node --test` scenarios + strict `tsc --noEmit`), exercising the extended domain contracts (Vault catalog non-interference, single-use geo pushdown, delimiter-safe idempotency, concurrent/re-entrant single-flight reconciliation, optimistic-locked `TaskState`) modeled against `9e7a095` interfaces:

```bash
cd spike
node --test tests/spike.test.ts   # Zero-install on Node 22.18+ / Node 24+
npm install && npm run typecheck  # Strict tsc --noEmit verification
```

See [`spike/README.md`](./spike/README.md) and [`spike/cordis.patch.example.yml`](./spike/cordis.patch.example.yml).

### 3. DeepSeek Harness Proposal & Technical RFC (`docs/deepseek-harness-proposal/`)

| Document | Description | English | 中文 |
|---|---|---|---|
| **Proposal Hub** | Overview, `0.4.0-rc.1` live findings vs `9e7a095` RFC baseline, and submission guide | [README.md](./docs/deepseek-harness-proposal/README.md) | [README.md](./docs/deepseek-harness-proposal/README.md) |
| **Short Discussion Opener (~2 min)** | Focused GitHub Discussion post anchored on live `0.4.0-rc.1` (`a27af8b2`) findings: what works out-of-tree (including `WorkspaceRegistry.deleteSession()`), 2 empirically reproduced `dsh-agent` frictions, and 2 narrow maintainer questions | [01-pitch-en.md](./docs/deepseek-harness-proposal/01-pitch-en.md) | [01-pitch-zh.md](./docs/deepseek-harness-proposal/01-pitch-zh.md) |
| **Full Background Technical RFC** | Full architecture specification originally modeled against `9e7a095`: domain-agnostic core seams, 5 composable community plugin domains, crash-recoverable state machine, hardened Vault/ABAC/pushdown, and phased validation gates | [02-rfc-architecture-en.md](./docs/deepseek-harness-proposal/02-rfc-architecture-en.md) | [02-rfc-architecture-zh.md](./docs/deepseek-harness-proposal/02-rfc-architecture-zh.md) |

### 4. Foundational Research & Prior-Art Notes (`docs/`, Chinese)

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
