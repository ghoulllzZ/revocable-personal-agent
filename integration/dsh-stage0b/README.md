# Stage-0b: Live Out-of-Tree Plugin Integration on DeepSeek Harness (`0.4.0-rc.1`)

This directory runs an **out-of-tree Cordis plugin** (`RevocablePersonalPlugin`) directly against an unmodified pinned checkout of [`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness) (`0.4.0-rc.1`, commit `a27af8b2`)—without vendoring or modifying any file inside `deepseek-harness`.

Unlike [`../../spike/`](../../spike/README.md) (Stage-0a, zero-dependency local contract-level simulation), every test here mounts real upstream services:
- `@deepseek-ai/cordis` (`Context`, `Service`)
- `@deepseek-ai/dsh-agent` (`AgentRegistry`)
- `@deepseek-ai/dsh-agent-loop` (`AgentLoop`)
- `@deepseek-ai/dsh-tools` (`ToolRuntime`) & `@deepseek-ai/dsh-tool-registry-native`
- `@deepseek-ai/dsh-workspace` (`WorkspaceRegistry`)
- `@deepseek-ai/dsh-session-persistence-jsonl`, `@deepseek-ai/dsh-session-store`, `@deepseek-ai/dsh-session-data-persisted`, `@deepseek-ai/dsh-session-projection`, `@deepseek-ai/dsh-system-prompt`, `@deepseek-ai/dsh-llm`

## Live Test Matrix (7 Passing Tests on Unmodified `a27af8b2`)

| Suite | Type | What Is Verified Live on `deepseek-harness@a27af8b2` |
|---|---|---|
| [`tests/01-dual-instance-isolation.spec.ts`](./tests/01-dual-instance-isolation.spec.ts) | ✅ Works out-of-tree (2 tests) | Pre-publication `AgentSetup` binds allowlists *before* `agent/created` fires; Housing A and Reimbursement B stay bidirectionally isolated; instance-local tools on `agent.ctx.tools` remain invisible to siblings/globals; disposing A leaves B operational. |
| [`tests/02-cas-revocation-pep.spec.ts`](./tests/02-cas-revocation-pep.spec.ts) | ✅ Works out-of-tree (2 tests) | Fine-grained CAS `revokeTool()` blocks the revoked tool via real `tools/pre-execute` while leaving sibling tools/instances intact; `emergencyFreeze()` cancels a tool call racing between async `tools/pre-execute` and `tools/execute` dispatch (anti-TOCTOU, zero tool body invocations). |
| [`tests/03-teardown-workspace-and-upstream-friction.spec.ts`](./tests/03-teardown-workspace-and-upstream-friction.spec.ts) | ✅ Out-of-tree + 2 live friction repros (3 tests) | ① Real `0.4.0-rc.1` `WorkspaceRegistry.deleteSession()` awaits our plugin's async `workspace/session-stop` external cleanup, seals a disk-persisted cross-restart tombstone via `workspace/session-deleted`, and keeps sibling B alive. ② **[Friction #1]** Unmodified `ctx.agents.resume()` still revives a tombstoned session when storage retains the JSONL log (no core admission guard). ③ **[Friction #2]** Direct `AgentHandle.dispose()` resolves *before* async `agent/disposed` listeners settle (fire-and-forget emit). |

## Quickstart

1. Prepare a pinned checkout of `deepseek-harness` (pure-TS core packages only—no native addons or Electron build required):

```bash
git clone --depth 1 --branch master https://github.com/deepseek-ai/deepseek-harness.git /tmp/dsh-stage0b
cd /tmp/dsh-stage0b
pnpm install --ignore-scripts --config.engine-strict=false \
  --filter @deepseek-ai/dsh-root \
  --filter @deepseek-ai/dsh-agent... \
  --filter @deepseek-ai/dsh-tools... \
  --filter @deepseek-ai/dsh-workspace... \
  --filter @deepseek-ai/dsh-agent-loop... \
  --filter @deepseek-ai/dsh-agent-loop-testkit... \
  --filter @deepseek-ai/dsh-tool-testkit...
```

2. Run the Stage-0b live integration suite from this repository:

```bash
# POSIX (macOS / Linux)
DSH_CHECKOUT=/tmp/dsh-stage0b node integration/dsh-stage0b/run-against-dsh.mjs

# Windows PowerShell
$env:DSH_CHECKOUT="$env:TEMP\dsh-stage0b-probe"; node integration/dsh-stage0b/run-against-dsh.mjs
```
