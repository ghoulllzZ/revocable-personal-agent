# Stage-0b: Live Out-of-Tree Plugin Integration on DeepSeek Harness (`0.4.0-rc.1`)

This directory runs an **out-of-tree Cordis plugin** (`RevocablePersonalPlugin`) directly against a real pinned checkout of [`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness) (`0.4.0-rc.1`, commit `a27af8b2`)—without vendoring or modifying any file inside `deepseek-harness`.

Unlike [`../../spike/`](../../spike/README.md) (Stage-0a, zero-dependency local contract-level simulation), every test here mounts real upstream services:
- `@deepseek-ai/cordis` (`Context`, `Service`)
- `@deepseek-ai/dsh-agent` (`AgentRegistry`)
- `@deepseek-ai/dsh-agent-loop` (`AgentLoop`)
- `@deepseek-ai/dsh-tools` (`ToolRuntime`) & `@deepseek-ai/dsh-tool-registry-native`
- `@deepseek-ai/dsh-workspace` (`WorkspaceRegistry`)
- `@deepseek-ai/dsh-session-store`, `@deepseek-ai/dsh-session-data-persisted`, `@deepseek-ai/dsh-session-projection`, `@deepseek-ai/dsh-system-prompt`, `@deepseek-ai/dsh-llm`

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
