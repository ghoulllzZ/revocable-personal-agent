# [RFC / 讨论提案] 面向可撤销多实例个人 Agent 的 DeepSeek Harness 通用生命周期缝隙探讨

> - **预计阅读时间**：约 2 分钟
> - **源码核对基线**：[`deepseek-ai/deepseek-harness@9e7a095`](https://github.com/deepseek-ai/deepseek-harness/commit/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b)
> - **Stage-0a 本地契约模拟（`node --test` + 严格 `tsc`；Stage-0b 真实 DSH 集成进行中）**：https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/spike
> - **配套详细技术 RFC（中文 / 英文）**：[02-rfc-architecture-zh.md](https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-zh.md) · [02-rfc-architecture-en.md](https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-en.md)
> - **英文投递版（可直接复制发 Discussions）**：https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/01-pitch-en.md

---

## 一句话摘要（TL;DR）

**DeepSeek Harness（`dsh`）** 已通过 Cordis（`ctx.effect`）、发布前作用域装配（[`packages/core/agent/src/index.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/agent/src/index.ts) 中的 `AgentSetup` / `AgentSetupCommit`）、按作用域过滤的工具拦截瀑布流（[`packages/core/tools/src/events.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/tools/src/events.ts) 中的 `tools/pre-execute`）、持久化投影（`ctx.sessionProjections`）以及类型化前后端网关（`@deepseek-ai/dsh-api-gateway`）搭好了非常清晰的微内核底座。

我们正在探索一套**完全位于内核之外的社区插件 Profile**（暂定名 `dsh-personal-bundle`，社区包命名空间 `dsh-community-personal-*`），用于支撑**可撤销按需个人 Agent**（用完即抛的并行隔离任务分身 × 长期留存的用户主权 Vault × 三桶卸载裁决）。

在对接真实 DSH 代码库（Stage-0b，进行中）之前，我们先基于 `9e7a095` 源码接口构建了 [零依赖 Stage-0a 本地 TypeScript 契约级模拟](https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/spike)，并识别出**两个对编码、子智能体与企业级场景同样有价值的通用核心局限**：

1. **`resume()` / `createFromData(data, { mode: 'restore' })` 缺少激活前准入/墓碑检查钩子**（并与 [Discussion `#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245) 讨论的单槽 `setFactory()` 相呼应）：延迟的回调、定时任务或前端重试可能误将已永久销毁的会话重新拉起。
2. **`agent/disposed` 目前是 fire-and-forget 的 `emit`，而非可等待的销毁前 Finalizer 边界**（[`AgentRegistry.emitDisposed`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/agent/src/index.ts#L569-L581)）：持有外部沙箱、远端 MCP 会话、租约或 `dsh-schedule` 任务的插件无法在 `handle.dispose()` 返回前完成异步核验清理。

所有个人领域概念（个人主权 Vault、ABAC、敏感计算下沉、独立于轮次内 `ctx.approval.request()` 的 Dashboard 带外同意回执、三桶卸载界面）**100% 留在 `packages/core/*` 之外**。

---

## 一、核心场景：双分身并行 + 可核验永久销毁

设想用户提出：*“帮我找公司 5 公里内、月租 5000 以下、采光好又安静的房子；顺便整理一下这个月的报销。”*

1. **发布前作用域隔离派生（`9e7a095` 现成能力即可实现）**：通过 `CreateAgentOptions.setup(agentCtx, agent)` + `dsh-scope` 并行派生 **找房分身 A**（`gen=1`）与 **报销分身 B**（`gen=1`），在 `agent/created` 发布**之前**即完成工具白名单与 `tools/pre-execute` PEP 拦截器绑定，避免“先启动后限制”窗口，两者互不可见。
2. **分级主权数据 + 本地敏感计算下沉（社区 Vault 插件）**：普通偏好走分类预授权；计算“距公司 5 公里内”时，在单次原子敏感授权下由本地 Vault 服务执行受控谓词 `geo.distance_bucket`，仅回传粗粒度信号（`{ within_5km: true, distance_bucket: "1-2km" }`），绝不把原始坐标送入大模型，同时按用户维度施加滑窗防聚合限流。
3. **永久销毁与三桶卸载裁决（Dashboard 带外 RPC）**：两周后用户在经 `@deepseek-ai/dsh-api-gateway` 接入的 Trust Dashboard 中发起销毁（使用独立同意回执服务，不误用依赖活跃轮次的 `ctx.approval.request()`），对三桶数据裁决：*用户明确事实*（保留）、*AI 推断*（永不静默转正）、*临时缓存*（清除）。CAS 原子推进 `generation + 1` 阻断旧租约（设计目标：P95 ≤ 2 秒，尚未基准实测），持久化可崩溃恢复的 Finalizer 排空资源并按 `drainPlanId` 幂等落盘 Vault，最终封存不可逆 **`DESTROYED` 墓碑**阻断任何后续恢复。报销分身 B 全程零影响。

---

## 二、`9e7a095` 现有能力 vs. 极简通用内核诉求

| 能力层 | DSH `9e7a095` 现状 | 拟议内核诉求（严格去领域化） |
|---|---|---|
| **发布前隔离与工具 PEP** | **现成可用**：`AgentSetup` + `agent.ctx`（`dsh-scope`）+ `tools/pre-execute` | *（首阶段无需改内核）* |
| **轮次内审批 vs. 带外同意** | `ctx.approval.request()` 强制要求 `turnOpen`（[`user-approval/src/index.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/interaction/user-approval/src/index.ts#L243-L251)） | *（不改 `ctx.approval`；Dashboard/卸载同意由社区回执插件独立承接）* |
| **缝隙 1（核心优先）· `dsh-agent` 准入与多工厂** | `setFactory()` 为单槽（见 [`#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245)）；`resume()` / `createFromData(data, { mode: 'restore' })` 无激活前准入钩子 | 保留原有 `create(CreateAgentOptions)`、`resume(ResumeAgentOptions)`、`createFromData(data, CreateAgentFromDataOptions)` 签名，增量增加可选多工厂路由与激活前准入/墓碑守卫 |
| **缝隙 2（核心优先）· `dsh-agent` 可等待销毁钩子** | `agent/disposed` 为 fire-and-forget `emit` | 可选、按需挂载的异步 `agent/before-dispose` / `agent/dispose-finalize` 钩子，仅透传通用 `{ agent, reason?, metadata? }`——内核不含任何 Vault/三桶语义 |
| **缝隙 3 & 4（延后/可选）** | `ToolExecution` 与 `ctx.sessionProjections` 已覆盖大部分需求 | 延后至真实集成原型证明现有 `dsh-scope` + `SessionEventMap` + `sessionProjections` 确实不足时再讨论 |

---

## 三、务实推进路径（先外部实证，再小步 PR）

1. **Stage-0a 已完成（[`spike/`](https://github.com/ghoulllzZ/revocable-personal-agent/tree/main/spike)）**：零运行时依赖的本地 TypeScript 契约级模拟（`node --test` + 严格 `tsc --noEmit`，12 项核心不变量测试通过，尚未接入真实 DSH 运行时），在本地模型上覆盖发布前 `AgentSetup` 双分身隔离、强制 `leaseGeneration` 与派发前防 TOCTOU 取消、单次敏感授权并发竞态、无干扰 Schema 目录防侧信道、抗分隔符碰撞跨用户幂等、暂停/失败态取消预览防误复活与 `DESTROYED` 不可逆、并发与同步重入单飞协调、跨重启外部资源回执核验、同步/异步防复活墓碑拦截与 `- insert:` `cordis.patch.yml` 格式校验。
2. **Stage-0b（进行中）**：基于固定版本的真实 `deepseek-harness` 代码库跑通 out-of-tree 插件原型，以真实集成证据驱动后续最小内核提案。
3. **小步上游 PR（若获官方认可）**：按 Seam 1 / Seam 2 拆成极小独立 PR 逐个推进，绝不一次性甩出庞大插件包 PR。

---

## 四、向维护者请教的 3 个聚焦问题

1. **准入钩子与多工厂（`dsh-agent`）**：官方是否愿意在 `resume()` / `createFromData(data, { mode: 'restore' })` 上开放可选的激活前准入钩子（以及呼应 [Discussion `#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245) 的多工厂路由），还是更倾向将实例级生命周期账本完全放在 `dsh-agent` 之上？
2. **可等待销毁 Finalizer（`dsh-agent`）**：是否愿意提供独立于 fire-and-forget `agent/disposed` 的可选异步销毁钩子，让管理外部沙箱、MCP 连接或 `dsh-schedule` 任务的插件在 `handle.dispose()` 结束前完成异步清理？
3. **双表面结构化状态（`sessionProjections` + `dsh-api-gateway`）**：对于需要与模型轮次共同修改结构化任务状态的浏览器面板，组合自定义 `SessionEventMap` 事件 + `ctx.sessionProjections` + `@deepseek-ai/dsh-api-gateway`（`typert`）命令是否是官方推荐的标准路径？

👉 **完整技术规范（TypeScript 接口、5 组社区插件域、崩溃可恢复状态机、加固后的 Vault/ABAC/计算下沉与分阶段验收门禁）**：https://github.com/ghoulllzZ/revocable-personal-agent/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-zh.md
