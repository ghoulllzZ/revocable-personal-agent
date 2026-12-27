# Stage-0b: Live Out-of-Tree Plugin Integration on DeepSeek Harness (`0.4.0-rc.1`)

This directory runs an **out-of-tree Cordis plugin** (`RevocablePersonalPlugin`) directly against an unmodified pinned checkout of [`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness) (`0.4.0-rc.1`, commit `a27af8b2`)—without vendoring or modifying any file inside `deepseek-harness`.

Unlike [`../../spike/`](../../spike/README.md) (Stage-0a, zero-dependency local contract-level simulation), this suite uses upstream services including
- `@deepseek-ai/cordis` (`Context`, `Service`)
- `@deepseek-ai/dsh-agent` (`AgentRegistry`)
- `@deepseek-ai/dsh-agent-loop` (`AgentLoop`)
- `@deepseek-ai/dsh-tools` (`ToolRuntime`) & `@deepseek-ai/dsh-tool-registry-native`
- `@deepseek-ai/dsh-workspace` (`WorkspaceRegistry`)
- `@deepseek-ai/dsh-session-persistence-jsonl`, `@deepseek-ai/dsh-session-store`, `@deepseek-ai/dsh-session-data-persisted`, `@deepseek-ai/dsh-session-projection`, `@deepseek-ai/dsh-system-prompt`, `@deepseek-ai/dsh-llm`

## Live Test Matrix on Unmodified `a27af8b2`

**10 passing Vitest tests (7 core integration + 3 hardening)**

| Suite | Type | What Is Verified Live on `deepseek-harness@a27af8b2` |
|---|---|---|
| [`tests/01-dual-instance-isolation.spec.ts`](./tests/01-dual-instance-isolation.spec.ts) | ✅ Works out-of-tree (2 tests) | Pre-publication `AgentSetup` binds allowlists *before* `agent/created` fires; Housing A and Reimbursement B stay bidirectionally isolated; instance-local tools on `agent.ctx.tools` remain invisible to siblings/globals; disposing A leaves B operational. |
| [`tests/02-cas-revocation-pep.spec.ts`](./tests/02-cas-revocation-pep.spec.ts) | ✅ 2 core + 1 hardening | Fine-grained CAS `revokeTool()` blocks the revoked tool via real `tools/pre-execute` while leaving sibling tools/instances intact; `emergencyFreeze()` cancels a tool call racing between async `tools/pre-execute` and `tools/execute` dispatch (anti-TOCTOU, zero tool body invocations). The operation cache evicts the oldest success first. |
| [`tests/03-teardown-workspace-and-upstream-friction.spec.ts`](./tests/03-teardown-workspace-and-upstream-friction.spec.ts) | ✅ 3 core + 2 hardening | ① Real `0.4.0-rc.1` `WorkspaceRegistry.deleteSession()` awaits our plugin's async `workspace/session-stop` external cleanup, seals a disk-persisted cross-restart tombstone via `workspace/session-deleted`, and keeps sibling B alive. ② **[Friction #1]** Unmodified `ctx.agents.resume()` still revives a tombstoned session when storage retains the JSONL log (no core admission guard). ③ **[Friction #2]** Direct `AgentHandle.dispose()` resolves *before* async `agent/disposed` listeners settle (fire-and-forget emit). Ledger tests verify atomic replacement, cleanup on failure and rejection of corrupt data. |

The plugin remembers the last `maxAppliedOps` successful operations across instances (default `10_000`). Replays do not refresh their position. After eviction, a replay goes through the normal generation check again.

## Quickstart

Use Node.js 24 (upstream specifies `^24.22.3` for this major) and pnpm 11.28.5, as pinned in DSH's `packageManager`. Start in this repository and use a fresh checkout outside it. The filtered install keeps optional platform packages available while skipping lifecycle scripts. The root supplies Vitest and `tsx`.

```bash
(
  set -e
  export DSH_CHECKOUT="$(mktemp -d)/deepseek-harness"
  git init "$DSH_CHECKOUT"
  cd "$DSH_CHECKOUT"
  git remote add origin https://github.com/deepseek-ai/deepseek-harness.git
  git fetch --depth 1 origin a27af8b2726eccfcbdbffc1c79b5100248bb81bc
  git checkout FETCH_HEAD
  pnpm install --ignore-scripts --config.engine-strict=false \
    --filter @deepseek-ai/dsh-root \
    --filter @deepseek-ai/dsh-agent... \
    --filter @deepseek-ai/dsh-tools... \
    --filter @deepseek-ai/dsh-workspace... \
    --filter @deepseek-ai/dsh-agent-loop... \
    --filter @deepseek-ai/dsh-agent-loop-testkit... \
    --filter @deepseek-ai/dsh-tool-testkit... \
    --filter @deepseek-ai/dsh-session-persistence-jsonl... \
    --filter @deepseek-ai/node-addon-system...
  pnpm run build:native-system
  cd -
  node integration/dsh-stage0b/run-against-dsh.mjs
)
```

On Windows, run the following PowerShell commands from this repository with a fresh destination.

```powershell
$env:DSH_CHECKOUT = Join-Path $env:TEMP "dsh-stage0b-probe"
git init "$env:DSH_CHECKOUT"
Push-Location "$env:DSH_CHECKOUT"
try {
  git remote add origin https://github.com/deepseek-ai/deepseek-harness.git
  git fetch --depth 1 origin a27af8b2726eccfcbdbffc1c79b5100248bb81bc
  git checkout FETCH_HEAD
  pnpm install --ignore-scripts --config.engine-strict=false `
    --filter @deepseek-ai/dsh-root `
    --filter @deepseek-ai/dsh-agent... `
    --filter @deepseek-ai/dsh-tools... `
    --filter @deepseek-ai/dsh-workspace... `
    --filter @deepseek-ai/dsh-agent-loop... `
    --filter @deepseek-ai/dsh-agent-loop-testkit... `
    --filter @deepseek-ai/dsh-tool-testkit... `
    --filter @deepseek-ai/dsh-session-persistence-jsonl... `
    --filter @deepseek-ai/node-addon-system...
  pnpm run build:native-system
} finally {
  Pop-Location
}
node integration/dsh-stage0b/run-against-dsh.mjs
```

## Platform support

Run `pnpm run build:native-system` in the DSH root before testing. It invokes `tsx native/system/scripts/build.ts --host-addon-only` and skips the Landlock executable. No Electron build is needed.

| Host | Locking path and build prerequisites | Output under `native/system/packages/` |
|---|---|---|
| Windows | Windows semaphore, no POSIX `flock`. Verified locally that the command exits 0. | None (no-op) |
| Linux (glibc, including Ubuntu) | `cc` and Node-API headers | `linux-<arch>/bin/glibc/system.node` |
| Linux (musl) | `musl-gcc` and Node-API headers | `linux-<arch>/bin/musl/system.node` |
| macOS | `cc` and Node-API headers | `darwin-<arch>/bin/system.node` |

On Linux and macOS, the build looks for `../include/node/node_api.h` relative to the directory containing the Node executable. For POSIX `flock`, `JsonlSessionPersistence` loads `system.node` from `@deepseek-ai/node-addon-system-<platform>-<arch>` on first lock acquisition. Skipping the build on a fresh checkout makes Friction #1 (`ctx.agents.resume()`) fail to load the addon before it can reproduce the resume behavior.
