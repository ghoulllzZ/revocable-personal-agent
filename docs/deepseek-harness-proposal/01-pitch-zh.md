# [讨论提案] 基于 `0.4.0-rc.1` 真实外置插件集成实测的 2 个 `dsh-agent` 通用生命周期接缝

> - **实机集成基线**：[`deepseek-ai/deepseek-harness@a27af8b2`](https://github.com/deepseek-ai/deepseek-harness/commit/a27af8b2726eccfcbdbffc1c79b5100248bb81bc)（`0.4.0-rc.1`）
> - **真实 `0.4.0-rc.1` 外置插件集成测试（7 项全过）**：https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/integration/dsh-stage0b
> - 测试前在固定版本的 DSH 根目录运行 `pnpm run build:native-system`。Windows 会跳过编译。Linux 和 macOS 需要 Node-API 头文件和 `cc`（musl 使用 `musl-gcc`）来构建 POSIX `flock` 插件。
> - **英文投递版（可直接发 Discussions）**：https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/01-pitch-en.md
> - **背景与可选完整 RFC（中 / 英）**：[02-rfc-architecture-zh.md](https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-zh.md) · [02-rfc-architecture-en.md](https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-en.md) · [Stage-0a 本地契约模拟](https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/spike)

---

## 背景（简述）

我们正在开发一个**完全位于内核之外的 Cordis 插件**（`RevocablePersonalPlugin`），用于管理可隔离、可即时撤权、可永久销毁的多实例 Agent（背景动机为个人 Agent 的主权 Vault / ABAC / 三桶卸载，全部保持在 `packages/core/*` 之外，详见背景 RFC）。

我们将该插件直接接入未修改的 **`deepseek-harness@a27af8b2`（`0.4.0-rc.1`）**（真实 `Context`、`AgentRegistry`、`AgentLoop`、`ToolRuntime`、`JsonlSessionPersistence` 与 `WorkspaceRegistry`）。实测表明绝大多数能力今天即可纯外置跑通：

- **纯外置已跑通（`01-dual-instance-isolation.spec.ts`、`02-cas-revocation-pep.spec.ts`）**：发布前 `AgentSetup` + `agentCtx.tools.restrict({ allow })` 在 `agent/created` 前即完成双实例隔离；作用域级 `tools/pre-execute` 与 `tools/execute` 在真实 `ToolRuntime` 上实现细粒度单工具 CAS 撤权、急停与在途防 TOCTOU 拦截。
- **已直接复用 `0.4.0-rc.1` 能力（`03-teardown-workspace-and-upstream-friction.spec.ts`）**：通过 `WorkspaceRegistry.deleteSession()` 触发永久删除时，`workspace/session-stop` 已经会等待外置插件的异步外部资源清理完成（受 `deleteReleaseTimeoutMs` 约束），`workspace/session-deleted` 负责落盘墓碑，且并行分身零受影响。

---

## 在未修改 `a27af8b2` 上实机复现的 2 处窄摩擦

我们的实机集成测试（`03-teardown-workspace-and-upstream-friction.spec.ts`）复现了 `@deepseek-ai/dsh-agent` 中仍存在的 2 个通用问题（对管理沙箱、子智能体、定时任务或已退休会话的任意插件均适用）：

| # | `a27af8b2` 实测行为 | 影响 | 极简去领域化诉求 |
|---|---|---|---|
| **1** | `0.4.0-rc.1` 已移除旧的 `createFromData(..., { mode: 'restore' })`，持久化恢复统一收口到 `ctx.agents.resume({ resumeSessionId })`。但 `AgentRegistry.resume()` 仍**无激活前准入钩子**：当存储中仍保留会话文件（如备份恢复、存储延迟清理或外部调用方绕过封装直接调用 `ctx.agents.resume()`）时，已被外置插件封存墓碑的会话仍会被重新复活。*（与 [Discussion `#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245) 中的单槽 `setFactory()` 相关。）* | 延迟回调、前端重试或其他插件直接调用 `ctx.agents.resume()` 可能意外复活已永久退休的会话。 | 在 `AgentRegistry` 提供可选、按需挂载的激活前准入守卫（例如 `registerAdmissionGuard`），内核不含任何领域类型。 |
| **2** | 虽然 `WorkspaceRegistry.deleteSession()` 会等待 `workspace/session-stop`，但**直接调用 `AgentHandle.dispose()`** 触发的 `agent/disposed` 仍是 fire-and-forget `emit`（`AgentRegistry.emitDisposed`），在异步清理监听器完成前即已返回（且 `installTurnArchiveAdmission` 响应 `workspace/session-stop` 时也不等待 turn 结算）。 | 不经 `WorkspaceRegistry.deleteSession()` 而直接调用 `handle.dispose()` 的宿主或插件，无法在 `dispose()` 返回前等待外部沙箱/MCP 会话/租约完成异步清理。 | 请确认官方是希望统一以 `WorkspaceRegistry.deleteSession()` / `workspace/session-stop` 作为唯一可等待清理边界，**还是**也愿意在 `dsh-agent` 的 `dispose()` 路径提供可选异步钩子（仅透传 `{ agent, reason?, metadata? }`）。 |

---

## 向维护者请教的 2 个问题

1. **`ctx.agents.resume()` 激活前准入守卫（`dsh-agent`）**：是否愿意在 `@deepseek-ai/dsh-agent` 中开放一个极小的可选准入守卫钩子，让外置生命周期/墓碑插件能统一拦截 `resume()`（以及与 [`#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245) 多工厂演进如何衔接）？
2. **可等待清理边界（`dsh-agent` vs. `dsh-workspace`）**：随着 `0.4.0-rc.1` 已引入带 `workspace/session-stop` 等待的 `WorkspaceRegistry.deleteSession()`，官方是否计划将其作为唯一标准的可等待销毁入口，还是仍欢迎在直接 `AgentHandle.dispose()` 上补充可选异步钩子？

其余所有能力均保持外置插件；若官方认可其中任一接缝，乐意按最小范围单独提交小 PR。可复现的 7 项实机集成测试见：https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/integration/dsh-stage0b。
