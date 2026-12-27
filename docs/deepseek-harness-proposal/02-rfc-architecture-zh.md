# 技术 RFC：基于 DeepSeek Harness 的可撤销按需个人 Agent 架构与插件体系详细设计（`dsh-personal-bundle`）

> [!NOTE]
> 本文是基于 `9e7a095` 撰写的背景架构设计。Stage-0b 已在未修改的 `deepseek-harness@a27af8b2`（`0.4.0-rc.1`）上完成，10 项 Vitest 测试全部通过（7 项核心集成 + 3 项加固）。
> 最新实测结论见[中文提案](./01-pitch-zh.md)、[英文提案](./01-pitch-en.md)和[外置插件集成测试](../../integration/dsh-stage0b/README.md)。
> 两版有出入时以 `a27af8b2` 为准。该版本已提供 `WorkspaceRegistry.deleteSession()`，并移除了 `createFromData(..., { mode: 'restore' })`。

> - **文档状态**：架构提案草案 / 社区 RFC（配套可执行 [`spike/`](../../spike/README.md)）
> - **日期**：2026 年 12 月 23 日
> - **已核验上游基线**：[`deepseek-ai/deepseek-harness@9e7a095`](https://github.com/deepseek-ai/deepseek-harness/commit/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b)
> - **配套精简投递版（2 分钟速读）**：[01-pitch-zh.md](./01-pitch-zh.md)
> - **英文完整版（可直接发 GitHub）**：[02-rfc-architecture-en.md](./02-rfc-architecture-en.md)
> - **原始可行性与架构基线**：[02-feasibility-and-architecture.md](../02-feasibility-and-architecture.md)
> - **目标运行时底座**：`deepseek-ai/deepseek-harness`（`@deepseek-ai/dsh-*` 与 `@deepseek-ai/cordis`）
> - **命名空间声明**：官方已有包保持 `@deepseek-ai/dsh-*`；本 RFC 中尚未实现的社区拟议插件统一采用中性占位命名空间 `dsh-community-personal-*`（暂定 Profile 名 `dsh-personal-bundle`），不暗示官方归属。

---

## 0. 摘要、核心设计原则与非目标边界

### 0.1 问题陈述

**DeepSeek Harness（`dsh`）** 基于 **Cordis** 时空可组合微内核，确立了极为优雅的 Agent 运行时工程范式：**一切皆插件**、通过依赖注入（`Service` / `inject`）声明协作、通过 **三角色解耦模式（定义 → 提供方 → 消费方）** 隔离抽象与实现，并通过 `ctx.effect` 与 `AgentHandle.dispose()` 保证运行时副作用可逆回滚。

但当我们将这套微内核从**开发者编码/自动化会话**推演至**面向个人阶段性任务的长期多实例平台**——例如用户同时并行运行一个为期 2 周的“找房分身”和一个按月运行的“报销分身”，通过自然语言对话与临时可视化面板双表面协作，并在任务结束后经显式许可彻底卸载分身、同时安全沉淀个人主权数据——在现有 `dsh-base` 之上会暴露出四块关键能力空缺：

1. **多蓝图并行派生、单调 `generation` + CAS 租约撤权、Finalizer 核验清理与防复活墓碑**；
2. **独立于会话生命周期的个人主权数据平面（`ctx.vault`）**：三维正交模型（`record_type × category × sensitivity`）、分类预授权 + 敏感单次原子消费、防聚合重识别检测与本地敏感计算下沉；
3. **声明式 `CapabilityContract` 能力契约、确定性变更分类器与 L0–L3 缺口补齐门禁**：平滑叠在 `dsh-mcp-client`、`dsh-skill`、`dsh-tools` 与 Creator Mode（`cordis-host-runner` / `cordis-client-runner`）之上；
4. **权威 `TaskState` 双表面实时同步、面向用户的信任控制面 Dashboard 与三桶卸载确认仪式（Drain Report）**。

### 0.2 总体集成策略：极简内核缝隙 + 端到端可插拔 Profile

为了严格尊重 DeepSeek Harness **“无特权核心 / 极简微内核”** 的设计哲学，本 RFC 将整套方案拆为边界清晰的两层：

- **Part A — `packages/core/*` 中的去领域化极简缝隙（Seams）**：优先聚焦 `dsh-agent` 的准入/多工厂与可等待销毁钩子（缝隙 1–2），并把工具/投影缝隙（缝隙 3–4）明确延后至真实集成验证证明 `9e7a095` 现有原语不足时再评估。内核中**绝不引入**任何个人 Vault、三桶仪式或 L2/L3 契约语义。
- **Part B — 完全外置的社区插件栈（`dsh-personal-bundle` / `dsh-community-personal-*`）**：严格按 DSH 三角色解耦模式组织的 5 组社区插件域，通过 `- insert:` 格式的 `cordis.patch.yml` 无侵入叠在 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` 之上，浏览器端 UI 经 `@deepseek-ai/dsh-api-gateway`（`typert`）受限 RPC 与宿主通信。

### 0.3 非目标与五条不可触碰的架构红线

| 编号 | 架构红线 | 明确工程承诺 |
|---|---|---|
| **R1** | **隔离话术红线** | 共享 LLM 推理服务前提下，仅承诺**工具、数据、上下文、租约与执行沙箱隔离**，绝不虚承诺“模型级物理隔离”（除非为高敏分身单独配置隔离推理后端）。 |
| **R2** | **同意不可代理红线** | 跨类 Vault 访问、敏感读取/外发、外部写操作、新增定时承诺、销毁实例必须经用户中介确认（轮次内走 `ctx.approval`，带外 Dashboard/卸载走独立同意回执服务），分身永不得自我授权。 |
| **R3** | **推断不污染红线** | AI 推断偏好默认隔离在桶 2，**永不静默转正为 `user_fact`**，必须经卸载确认仪式或显式复核由用户裁决。 |
| **R4** | **自治必可刹红线** | 所有后台/定时承诺（`@deepseek-ai/dsh-schedule`）严格绑定 `(instanceId, generation)`，在 Trust Dashboard 一眼可见，支持 CAS 原子撤权急停（设计目标：P95 ≤ 2 秒，尚未基准实测）。 |
| **R5** | **防组合绕过与诚实边界红线** | 敏感判定同时覆盖单条字段与滑窗查询集合（防三角定位重识别）；受限商业数据源不造假、透明降级；销毁核验诚实区分平台可控零残留与第三方不可逆外部副作用。 |

---

## 一、领域模型：三生命周期彻底分离与 Cordis 五层作用域

### 1.1 精准定义“只读通用底座”与三大核心对象

所谓“空白通用 Agent 入口”，并非连约束都没有的白纸，而是**不预置具体业务知识、不默认持有个人历史数据、不预授业务账号凭据的只读通用运行时底座**（`@deepseek-ai/dsh-base` + 个人 Profile 底座）。它只内建通用推理循环、工具/技能/MCP 协议、数据授权客户端、`TaskState` 协议与生命周期状态机。

运行时必须严格分离三种对象：

| 核心对象 | 生命周期与可变性 | 承载内容 | 架构类比 |
|---|---|---|---|
| **`AgentBlueprint`** | 可复用、可版本化、无用户态 | 目标模板、必需/可选 `CapabilityContract` 清单、受控 UI 面板模板、默认护栏 | Spring `BeanDefinition` / Akka `Props` / DSH Profile Overlay |
| **`AgentInstance`** | 随阶段性任务派生与销毁；以 `(instanceId, generation)` 唯一标识 | 独立 Cordis `Scope`、沙箱/临时卷、独立 `Session`、权威 `TaskState`、受限 `Lease`、绑定定时任务、临时 UI 面板 | Orleans Virtual Actor / DSH `AgentHandle` + Lease |
| **`PersonalRecord`** | 独立长期留存（以年计），归属于用户而非任何会话 | 带溯源与有效期的个人事实、已确认偏好、敏感记录、ABAC 策略 | Solid Pod / Local-first Vault |

> **核心铁律**：哪怕基于完全相同的 `AgentBlueprint` 重新派生新分身，也必须分配全新 `instanceId`、`generation = 1` 与全新 `Lease`，绝不自动继承已销毁或并行兄弟分身的任何授权。

### 1.2 基于 Cordis 的五层作用域设计

传统静态 DI 容器（如 Spring `prototype` Bean）只管创建、不管销毁回调。Cordis 凭借可逆副作用（`ctx.effect`）与作用域 `Fiber` 迈出了一大步；面向持有外部租约与异步回调的个人长任务分身，我们将 Cordis 上下文组织为**五层清晰作用域**：

| 作用域层级 | 生命周期 | 托管资源示例 | 隔离与共享规则 |
|---|---|---|---|
| **1. `Platform`** | 宿主进程常驻 | 只读底座（`dsh-base`）、可信 UI 组件目录、`CapabilityRegistry`、策略引擎 | 跨用户/分身只读共享 |
| **2. `User`** | 用户长期主权 | `PersonalRecord` Vault（`ctx.vault`）、分类预授权策略、墓碑账本、审计日志 | 严格按用户隔离 |
| **3. `AgentInstance`** | 派生至核验 `DESTROYED` | 独立 `dsh-scope`、`dsh-session`、临时沙箱卷、`TaskState`、工具句柄、`Lease`、绑定 `dsh-schedule` 任务、临时 UI 面板 | **单分身 `(instanceId, generation)` 独占，严禁跨分身共享** |
| **4. `Run`** | 单次推理/任务轮次 | 本轮 LLM 上下文、步数/费用预算、协作超时信号 | 单轮结束自动释放 |
| **5. `Invocation`** | 单次敏感调用 | 敏感记录单次原子授权凭证、高风险外写审批 | **首次使用原子消费、用后即废、防重放** |

---

## 二、与 DeepSeek Harness 真实代码库的精准映射（`9e7a095`）

本方案不重复造轮子，直接对齐 [`deepseek-ai/deepseek-harness@9e7a095`](https://github.com/deepseek-ai/deepseek-harness/commit/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b) 中已核验的真实包与服务名：

| 架构子系统 | 已核验 DSH 包与服务名（`9e7a095`） | 集成策略 | 在 `dsh-personal-bundle` 中的职责 |
|---|---|---|---|
| 微内核 DI 与可逆副作用 | `@deepseek-ai/cordis` | **直接复用** | `Context`、`Service`、`inject`、`ctx.effect()`、`ctx.on()` |
| Agent 生命周期、发布前装配与句柄 | `@deepseek-ai/dsh-agent`（`ctx.agents`、`AgentSetup`、`AgentSetupCommit`、`AgentHandle`） | **复用 `AgentSetup` + 极简缝隙 1 & 2** | 发布前经 `setup(agentCtx, agent)` 完成作用域绑定；增量准入/墓碑守卫（缝隙 1）与可选异步销毁钩子（缝隙 2） |
| 实例级工具与事件隔离 | `@deepseek-ai/dsh-scope`（`agent.ctx`、`scopeTarget`） | **直接复用** *（可选缝隙 3 延后）* | 在 `AgentSetup` 中绑定实例级 `agentCtx.tools.restrict()` 与定向监听 |
| 工具执行管道与拦截器 | `@deepseek-ai/dsh-tools`（`ctx.tools`，事件 `tools/pre-execute`、`tools/execute`、`tools/post-execute`） | **直接复用** *（可选缝隙 3 延后）* | `tools/pre-execute` 瀑布流 PEP 执法、`tools/post-execute` 输出溯源检查 |
| 事件溯源存储与状态折叠 | `@deepseek-ai/dsh-session`（`ctx.sessions`）、`@deepseek-ai/dsh-session-store`、`@deepseek-ai/dsh-session-projection`（`ctx.sessionProjections`） | **经 `SessionEventMap` 复用** *（可选缝隙 4 延后）* | 只追加审计日志 + 同步 `ProjectionDefinition` 折叠权威 `TaskState` |
| 轮次内审批 vs. 带外同意 | `@deepseek-ai/dsh-user-approval`（`ctx.approval`，要求活跃轮次 `turnOpen`）+ *（新增）* `dsh-community-personal-consent-receipts` | **轮次内复用 `ctx.approval` + 独立带外回执服务** | `ctx.approval.request()` 承接轮次内工具确认；独立回执插件承接空闲态/Dashboard/卸载同意 |
| 前后端类型化 RPC 网关 | `@deepseek-ai/dsh-api-gateway`（`typert` lookups & contexts） | **直接复用** | 受限 RPC 通道，浏览器 UI 插件绝不直接 `inject` 宿主机服务 |
| 外部工具与渐进式技能 | `@deepseek-ai/dsh-mcp-client`、`@deepseek-ai/dsh-skill` | **社区元数据插件增强** | 叠加 `CapabilityContract`（溯源字段、出站白名单、`brokered_lease`、清理钩子） |
| 执行沙箱与文件守卫 | `@deepseek-ai/dsh-sandbox-policy`、`@deepseek-ai/dsh-fs-observation-policy`、`@deepseek-ai/dsh-sandbox-local` | **插件扩展** | 默认拒绝出站、每实例独立临时卷、无凭据沙箱（可升级 Docker / microVM） |
| 定时任务与后台承诺 | `@deepseek-ai/dsh-schedule`（`packages/schedule/schedule`） | **`dsh-community-personal-schedule-guard` 包装** | 将定时任务强绑定 `(instanceId, generation)` + 触发前墓碑核验 + Dashboard 展示 |
| 动态代码与界面扩展 | `@deepseek-ai/dsh-cordis-host-runner`、`@deepseek-ai/dsh-cordis-client-runner`、`@deepseek-ai/dsh-client-ui-cordis`、`@deepseek-ai/dsh-tool-cordis` | **社区插件扩展** | 宿主机预检 + 容器沙箱验证 L2/L3 缺口；浏览器端经 `dsh-api-gateway` 渲染受控面板与信任中心 |
| 个人主权 Vault / ABAC / 计算下沉 | *（拟议社区包）* `dsh-community-personal-vault-*` | **新增三角色插件族** | 严格单向依赖 `vaultStore → vaultAbac → vault`、分级 ABAC、受控本地计算下沉 |
| 控制平面与卸载仪式 | *（拟议社区包）* `dsh-community-personal-blueprint`、`change-classifier`、`teardown-finalizer`、`trust-dashboard` | **新增社区插件族** | 需求四要素拆分、确定性路由、落盘可崩溃恢复 Finalizer、三桶卸载确认单 |

### 2.1 端到端三平面 × Cordis 分层架构总图

```mermaid
flowchart TB
    subgraph UI["用户交互与信任控制面 (Browser · @deepseek-ai/dsh-client-ui-cordis 经 dsh-api-gateway RPC)"]
        Chat["统一自然语言入口"]
        Dash["personal-trust-dashboard\n(活跃分身 · 生效租约与定时承诺 · 紧急急停 · 一键销毁)"]
        PanelA["临时面板 A：找房对比\n(受控 A2UI/MCP Apps + 强制数据溯源徽章)"]
        PanelB["临时面板 B：报销清单\n(受控结构化面板)"]
        RitualUI["personal-teardown-ritual\n(三桶卸载确认单 · 带外同意回执)"]
        VaultUI["个人数据与授权中心"]
    end

    subgraph CP["控制平面插件族 (dsh-community-personal-*)"]
        ReqParser["需求四要素解析器\n(硬约束 / 软偏好 / 能力需求 / 验收边界)"]
        ChgCls["personal-change-classifier\n(8 类确定性变更路由)"]
        CapReg["personal-capability-contract\n(覆盖 MCP 与 Skills 的契约层)"]
        GapSyn["personal-gap-synthesizer\n(L0-L3 补齐 · L3 进容器沙箱)"]
        Gate["同意与审批门禁\n(轮次内 ctx.approval + 带外 consentReceipts)"]
        LC["personal-teardown-finalizer & personal-reconciler\n(AgentSetup 派生 · 落盘五阶段核验回收)"]
    end

    subgraph RP["运行平面 (@deepseek-ai/dsh-base + 可选缝隙 1-2)"]
        BaseImg["只读通用底座 Profile\n(@deepseek-ai/dsh-base)"]
        InstA["派生实例 A：找房分身\n(dsh-scope A · Session A · TaskState A · gen=1)"]
        InstB["派生实例 B：报销分身\n(dsh-scope B · Session B · TaskState B · gen=1)"]
        StateBus["personal-task-state\n(基于 sessionProjections 的乐观锁状态与 AG-UI 事件)"]
        Sched["@deepseek-ai/dsh-schedule + personal-schedule-guard\n(绑定 instanceId + generation)"]
        PEP["personal-lease-pep & 凭据托管出站网关\n(tools/pre-execute 瀑布流拦截器 · CAS generation 校验)"]
    end

    subgraph DP["个人数据平面插件族 (单向链: vaultStore -> vaultAbac -> vault)"]
        DataProxy["personal-tool-vault & personal-vault-pushdown\n(仅目录发现 · 受控本地敏感计算下沉)"]
        ABAC["personal-vault-abac\n(分类预授权 · 单次原子消费 · 按用户防聚合)"]
        Vault["personal-vault-sqlite\n(MVCC · user_fact / ai_inference / temporary)"]
        Audit["持久化不可逆墓碑账本与最小化审计日志"]
    end

    Ext["已授权外部服务\n(MCP Server · 地图 API · 受控外部 VR 链接)"]

    UI --> CP
    UI <--> StateBus
    Dash --> LC
    RitualUI --> LC
    VaultUI <--> DP

    ReqParser --> ChgCls
    ChgCls --> CapReg
    CapReg --> GapSyn --> Gate --> LC

    LC --> BaseImg
    BaseImg -.派生.-> InstA
    BaseImg -.派生.-> InstB
    InstA <--> StateBus
    InstB <--> StateBus
    InstA --> PEP
    InstB --> PEP
    Sched --> PEP
    PEP --> Ext
    PEP <--> DataProxy
    DataProxy <--> ABAC <--> Vault
    LC <--> Audit
    LC <--> Vault
```

---

## 三、Part A — `packages/core/*` 中的去领域化极简缝隙

以下扩展点严格保持**纯增量、去领域化、100% 向后兼容**（对照 [`deepseek-ai/deepseek-harness@9e7a095`](https://github.com/deepseek-ai/deepseek-harness/commit/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b) 核验）。`packages/core/*` 中**绝不塞入**个人 Vault、三桶卸载或 L2/L3 契约等上层领域概念：

- **核心优先缝隙（缝隙 1 & 2）**：对应 `packages/core/agent/src/index.ts@9e7a095` 中已核验的真实运行时缺口。
- **可选/延后缝隙（缝隙 3 & 4）**：先以纯外部插件方式基于 `9e7a095` 现成能力（`AgentSetup`、`dsh-scope`、`tools/pre-execute`、`SessionEventMap`、`ctx.sessionProjections`、`dsh-api-gateway`）实现，仅在真实集成遇到硬阻滞时再讨论内核改动。

### 3.1 缝隙 1（`packages/core/agent`，核心优先）：增量命名工厂与激活前准入守卫

**已核验 `9e7a095` 摩擦**（[`packages/core/agent/src/index.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/agent/src/index.ts)）：
1. `AgentRegistry.setFactory(factory)` 为单槽注册（见 [Discussion `#7245`](https://github.com/deepseek-ai/deepseek-harness/discussions/7245)）；
2. `create(CreateAgentOptions)`、`resume(ResumeAgentOptions)` 与 `createFromData(data, CreateAgentFromDataOptions)` 均无激活前准入钩子，延迟回调或重试可能复活已退休会话。

**纯增量扩展（完整保留既有签名）：**

```ts
// packages/core/agent/src/index.ts（基于 9e7a095 纯增量扩展）
// 保留现有 CreateAgentOptions(sessionId)、ResumeAgentOptions(resumeSessionId)、
// CreateAgentFromDataOptions(mode: 'create' | 'restore') 与 AgentHandle({ agent, dispose() })。

export interface AgentAdmissionContext {
  readonly sessionId: SessionId
  readonly mode: 'create' | 'resume' | 'restore'
  readonly factoryName: string
}

/** 领域无关的激活前准入守卫（可用于墓碑拦截、配额检查、维护锁等） */
export interface AgentAdmissionGuard {
  assertAllowed(ctx: AgentAdmissionContext): Promise<void> | void
}

export interface CreateAgentOptions {
  readonly sessionId: SessionId
  // ...完整保留 9e7a095 既有字段（meta, seed, parentSource, agentOptions, signal, setup）
  /** 可选命名工厂选择；缺省时沿用既有 setFactory() 默认槽位 */
  readonly factoryName?: string
}

export interface ResumeAgentOptions {
  readonly resumeSessionId: SessionId
  // ...完整保留 9e7a095 既有字段（agentOptions, signal, setup）
  readonly factoryName?: string
}

export interface CreateAgentFromDataOptions {
  readonly mode: 'create' | 'restore'
  // ...完整保留 9e7a095 既有字段（agentOptions, signal, setup）
  readonly factoryName?: string
}

// AgentRegistry 增量方法（setFactory 保持为 'default' 槽位语法糖）：
//   registerFactory(name: string, factory: AgentFactory): () => void
//   registerAdmissionGuard(guard: AgentAdmissionGuard): () => void
```

> **`instanceId`、`generation`、CAS `bumpGeneration` 与墓碑账本全部留在内核之外**：由上层社区插件 `dsh-community-personal-teardown-finalizer` 持久化 `sessionId → instanceId` 映射、代际号与墓碑，并通过 `registerAdmissionGuard` 拦截 `resume()` 与 `createFromData(data, { mode: 'restore' })`。

### 3.2 缝隙 2（`packages/core/agent`，核心优先）：可选异步销毁 Finalizer 钩子

**已核验 `9e7a095` 行为**：`AgentHandle.dispose()` 执行五步进程内退场，而 [`AgentRegistry.emitDisposed`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/agent/src/index.ts#L569-L581) 以 fire-and-forget `emit` 派发 `agent/disposed`，不等待异步清理。

**去领域化通用钩子（内核不含任何 Vault / 三桶 / 残余报告类型）：**

```ts
// packages/core/agent/src/index.ts（@deepseek-ai/cordis 增量事件）

export interface AgentDisposeMeta {
  readonly agent: Agent
  /** 开放式原因标识（如 'owner_dispose'、'host_shutdown'、'plugin_teardown'） */
  readonly reason?: string
  /** 可选不透明插件关联元数据（内核不解析） */
  readonly metadata?: Readonly<Record<string, unknown>>
}

// 增量 Cordis 事件（无监听者时零开销直通）：
// 1. 'agent/before-dispose'   (bail/serial：销毁前可选准入/拦截)
// 2. 'agent/dispose-finalize' (带超时控制的并行 await：插件排空外部沙箱/MCP/定时资源)
// 既有 'agent/disposed' 保持不变。
```

> **严格区分“运行时释放”与“永久业务销毁”**：常规 `handle.dispose()`（空闲回收、宿主重启）**绝不触发**个人数据销毁或写入 `DESTROYED` 墓碑；永久销毁仅能通过上层 `dsh-community-personal-teardown-finalizer` 持有效带外同意回执发起，并在其 `DRAINING` 阶段调用 `handle.dispose()`。

### 3.3 缝隙 3（`packages/core/tools`，可选/延后）：不透明执行标签

`dsh-tools` 已提供 `tools/pre-execute` / `tools/execute` / `tools/post-execute` 瀑布流与 `exec.agent`（[`packages/core/tools/src/contracts.ts`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/tools/src/contracts.ts#L311-L330)）。仅当外部插件的 WeakMap/作用域关联确实不足时，再考虑在 `ToolDefinition` / `ToolExecution` 增加不透明 `tags?: Readonly<Record<string, unknown>>`；完整 `CapabilityContract` 字段（`trustTier`、`sideEffect`、`allowedEgress`、`credentialMode`、`requiredProvenanceFields`）**100% 留在社区插件 `dsh-community-personal-capability-contract` 内**。

### 3.4 缝隙 4（`packages/session/session-projection`，可选/延后）：乐观锁命令约定

Stage 0 无需改核心，直接由 `dsh-community-personal-task-state` 组合自定义 `SessionEventMap` + `ctx.sessionProjections` + `@deepseek-ai/dsh-api-gateway`（`typert`）实现带冲突/幂等/撤权闭环的命令契约：

```ts
export interface StateCommand<TPatch = unknown> {
  readonly instanceId: string
  readonly generation: number         // 拒绝已撤权或过期代际命令
  readonly commandId: string          // 幂等键
  readonly expectedRevision: number   // 乐观锁版本号
  readonly actor: 'user_panel' | 'agent_turn' | 'lifecycle_controller'
  readonly op: string
  readonly payload: TPatch
}

export type StateCommitResult<TState = unknown> =
  | { readonly status: 'committed'; readonly revision: number; readonly delta: JsonPatchOperation[] }
  | { readonly status: 'duplicate'; readonly revision: number; readonly snapshot: TState }
  | { readonly status: 'version_conflict'; readonly currentRevision: number; readonly snapshot: TState }
  | { readonly status: 'revoked'; readonly liveGeneration: number; readonly lifecycleState: string }
```

客户端遇到 `version_conflict` 或检测到版本号跳号（`incomingRevision > localRevision + 1`）时，自动从权威 `snapshot` 全量重同步。

---

## 四、Part B — 外置社区插件栈（`dsh-personal-bundle`）

### 4.1 五组社区插件域与已核验依赖矩阵

以下插件包均为**尚未发布的社区拟议包**（采用中性命名空间 `dsh-community-personal-*`，与官方 `@deepseek-ai/dsh-*` 严格区分），依赖服务名均对齐 `9e7a095` 真实源码（`agents`、`tools`、`sessions`、`sessionProjections`、`approval`、`schedule`、`skills`、`typertGateway`）：

- **Vault 严格单向依赖链**：`vaultStore`（`dsh-community-personal-vault-sqlite`）→ `vaultAbac` → `vault`（`ctx.vault` 门面）→ `vaultPushdown` & `tool-vault`，消除存储与门面间的循环依赖。
- **前后端严格 RPC 边界**：浏览器端 UI 插件（`ui-a2ui`、`trust-dashboard`、`teardown-ritual`）运行在 `@deepseek-ai/dsh-web-app` / `@deepseek-ai/dsh-client-ui-cordis` 中，全部通过 **`@deepseek-ai/dsh-api-gateway`（`typert`）受限 RPC** 读写宿主机状态，绝不直接 `inject` 宿主服务。

| 所属平面 | 拟议社区包名 | 角色与运行侧 | 已核验 `inject` / RPC 边界 | `provide` 服务 / 职责 | `ctx.effect` 可逆清理行为 |
|---|---|---|---|---|---|
| **1. 个人数据平面** | `dsh-community-personal-vault-sqlite` | 存储提供方（宿主） | *（无）* | `ctx.vaultStore`（MVCC 存储、乐观锁写、审计日志） | 关闭数据库连接池 |
| **1. 个人数据平面** | `dsh-community-personal-vault-abac` | 策略提供方（宿主） | `vaultStore`、`leases`、`approval`、`consentReceipts` | `ctx.vaultAbac`（NIST ABAC、单次原子授权、按用户防聚合） | 清空一次性凭证并摘除拦截器 |
| **1. 个人数据平面** | `dsh-community-personal-vault` | 门面服务（宿主） | `vaultStore`、`vaultAbac` | `ctx.vault`（`PersonalRecord` API、仅目录发现、幂等卸载落盘） | 注销 `ctx.vault` 门面 |
| **1. 个人数据平面** | `dsh-community-personal-vault-pushdown` | 可信本地服务（宿主） | `vaultStore`、`vaultAbac` | `ctx.vaultPushdown`（受控谓词注册表如 `geo.distance_bucket`） | 注销本地计算谓词 |
| **1. 个人数据平面** | `dsh-community-personal-tool-vault` | 模型消费方（宿主） | `tools`、`vault`、`vaultPushdown` | 向模型暴露仅目录发现 `vault_list_catalog` 与受控查询/下沉工具 | 注销模型侧 Vault 工具 |
| **2. 运行与回收** | `dsh-community-personal-consent-receipts` | 提供方（宿主） | `typertGateway` | `ctx.consentReceipts`（Dashboard/卸载带外同意回执，独立于轮次内 `ctx.approval`） | 清理待核验回执处理器 |
| **2. 运行与回收** | `dsh-community-personal-lease-pep` | 提供方 + 拦截器（宿主） | `agents`、`tools`、`approval` | `ctx.leases`（挂载 `tools/pre-execute` 的 CAS `generation` PEP + 托管凭据代理） | 吊销活跃 Lease 并移除 `tools/pre-execute` 监听 |
| **2. 运行与回收** | `dsh-community-personal-schedule-guard` | 拦截器（宿主） | `agents`、`leases`、`schedule` | 将 `@deepseek-ai/dsh-schedule` 绑定 `(instanceId, generation)` + 墓碑核验 | 销毁/急停时取消实例定时任务 |
| **2. 运行与回收** | `dsh-community-personal-teardown-finalizer` | 提供方（宿主） | `agents`、`leases`、`vault`、`consentReceipts` | `ctx.teardown`（落盘五阶段 Finalizer + `sessionId → instanceId` 墓碑账本） | 注销销毁钩子与准入守卫 |
| **2. 运行与回收** | `dsh-community-personal-reconciler` | 后台服务（宿主） | `teardown` | 基于持久化账本周期性补偿恢复 `CLEANUP_PENDING` | 宿主退出时停止巡检定时器 |
| **3. 控制平面** | `dsh-community-personal-blueprint` | 提供方（宿主） | `agents` | `ctx.blueprints`（`AgentBlueprintRegistry`，对齐 `dsh-agent-preset-registry`） | 卸载时注销蓝图定义 |
| **3. 控制平面** | `dsh-community-personal-change-classifier` | 提供方（宿主） | `agents`、`blueprints`、`consentReceipts` | `ctx.changeClassifier`（8 类确定性路由） | 解除轮次路由监听 |
| **3. 控制平面** | `dsh-community-personal-capability-contract` | 提供方（宿主） | `tools`、`skills` | `ctx.contracts`（签名 `CapabilityContract` 覆盖层、硬过滤与缺口诊断） | 恢复基础工具目录视图 |
| **3. 控制平面** | `dsh-community-personal-gap-synthesizer` | 消费方（宿主） | `contracts`、`consentReceipts` | L0–L3 缺口补齐（`node:vm` 仅做预检，不可信 L3 必须进容器/microVM 沙箱） | 卸载临时生成的插件 Fiber |
| **4. 双表面同步** | `dsh-community-personal-task-state` | 提供方（宿主） | `sessions`、`sessionProjections`、`agents`、`typertGateway` | `ctx.taskState`（基于 `SessionEventMap` + `sessionProjections` + `typert` 命令） | 解除投影与 RPC 处理器 |
| **4. 双表面同步** | `dsh-community-personal-ui-a2ui` | 前端消费方（浏览器） | `dsh-client-ui-cordis` + `dsh-api-gateway` RPC | 受控可信 React 组件目录 + 强制数据溯源徽章 | 收到 `DESTROYED` 时卸载临时面板 |
| **5. 信任与卸载 UI** | `dsh-community-personal-trust-dashboard` | 前端消费方（浏览器） | `dsh-client-ui-cordis` + `dsh-api-gateway` RPC | 用户信任控制中心（活跃分身、租约、定时承诺、紧急急停），经受限 RPC 通信 | 卸载侧边栏与仪表盘视图 |
| **5. 信任与卸载 UI** | `dsh-community-personal-teardown-ritual` | 前端消费方（浏览器） | `dsh-client-ui-cordis` + `dsh-api-gateway` RPC | 三桶卸载确认单交互 UI，经 RPC 签发带外同意回执 | 卸载确认抽屉/弹窗视图 |

### 4.2 通过 `cordis.patch.yml` 无侵入组合 Profile（已对齐 `- insert:` 真实格式）

经核验 [`packages/bundle/base/cordis.patch.yml`](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/bundle/base/cordis.patch.yml)，DSH 补丁配置采用顶层操作序列（`- insert:`），而非 `plugins:` 映射；宿主与前端条目分别挂载（以下 `dsh-community-personal-*` 包均为**拟议示意、尚未发布**，参见 [`spike/cordis.patch.example.yml`](../../spike/cordis.patch.example.yml)）：

```yaml
# 宿主侧 Profile Patch（叠在 @deepseek-ai/dsh-base 之上）
- insert:
    # 1. 个人主权数据平面（严格单向依赖：store -> abac -> vault -> pushdown/tools）
    - id: personal-vault-store
      name: 'dsh-community-personal-vault-sqlite'
      config:
        dbPath: '${DSH_HOME}/personal-vault.db'
        enableAuditTombstones: true
    - id: personal-vault-abac
      name: 'dsh-community-personal-vault-abac'
      config:
        sensitiveGrantTtlSec: 60
        aggregationWindowSec: 300
        maxGeoQueriesPerWindow: 5
    - id: personal-vault
      name: 'dsh-community-personal-vault'
    - id: personal-vault-pushdown
      name: 'dsh-community-personal-vault-pushdown'
    - id: personal-vault-tools
      name: 'dsh-community-personal-tool-vault'

    # 2. 带外同意回执、Lease PEP 与落盘核验回收
    - id: personal-consent-receipts
      name: 'dsh-community-personal-consent-receipts'
    - id: personal-lease-pep
      name: 'dsh-community-personal-lease-pep'
      config:
        defaultEgressPolicy: deny
        revocationTargetSlaMs: 2000
        credentialBrokerMode: gateway_only
    - id: personal-schedule-guard
      name: 'dsh-community-personal-schedule-guard'
    - id: personal-teardown-finalizer
      name: 'dsh-community-personal-teardown-finalizer'
      config:
        drainTimeoutSec: 30
        requireThreeBucketRitual: true
    - id: personal-reconciler
      name: 'dsh-community-personal-reconciler'
      config:
        reconcileIntervalSec: 60

    # 3. 控制平面与权威 TaskState
    - id: personal-blueprints
      name: 'dsh-community-personal-blueprint'
    - id: personal-change-classifier
      name: 'dsh-community-personal-change-classifier'
    - id: personal-capability-contracts
      name: 'dsh-community-personal-capability-contract'
    - id: personal-gap-synthesizer
      name: 'dsh-community-personal-gap-synthesizer'
      config:
        maxAutoTier: L2 # 不可信 L3 代码必须经 OS/容器/microVM 沙箱 + 人工显式审批
        promotePrivateArtifactsToSharedCatalog: false
    - id: personal-task-state
      name: 'dsh-community-personal-task-state'

# 浏览器客户端 Profile Patch（单独叠在 @deepseek-ai/dsh-web-app 之上，经 dsh-api-gateway RPC 通信）
- insert:
    - id: personal-ui-a2ui
      name: 'dsh-community-personal-ui-a2ui'
      config:
        enforceProvenanceBadges: true
    - id: personal-trust-dashboard
      name: 'dsh-community-personal-trust-dashboard'
    - id: personal-teardown-ritual
      name: 'dsh-community-personal-teardown-ritual'
```

---

### 4.3 控制平面插件详设：四要素解析、变更路由、能力契约与 L0–L3 补齐

#### 4.3.1 四类需求要素拆分与显式歧义澄清

派生前，需求解析器将用户自然语言精准拆分为四类不同性质的要素（防止把软偏好误作硬过滤，或静默降级能力缺口）：

```yaml
goal:
  type: housing_search
  objective: find_compare_and_recommend_housing

hard_constraints:               # 硬约束：精确过滤；变更时仅触发轻量 PARAM_UPDATE
  monthly_rent: { max: 5000, currency: CNY }
  distance:
    max_meters: 5000
    reference: sensitive.work_location
    measure: unresolved         # 歧义：直线距离 vs 通勤距离 -> PREVIEW 前进入 NEEDS_INPUT 澄清

soft_preferences:               # 软目标：用于多维排序与解释性推荐
  - natural_light
  - quiet_environment

required_capabilities:          # 必需能力：驱动 CapabilityContract 解析
  - housing.search
  - housing.normalize
  - geo.distance_bucket
  - housing.filter_and_rank
  - ui.housing_comparison_panel

optional_capabilities:          # 增强能力：缺失时必须显式说明降级方案
  - housing.floorplan_view
  - housing.vr_external_link

acceptance_criteria:            # 验收边界：防虚假全量与幻觉
  - 每个房源必须标注真实 source_name 与 collected_at
  - 明确声明覆盖范围与 missing_fields，不得宣称全网全量

lifecycle:
  mode: user_managed_until_teardown
```

#### 4.3.2 显式八路确定性变更分类器（`dsh-community-personal-change-classifier`）

运行期用户的自然语言输入经显式路由分级处理，避免每次微调条件都把整个 Agent 推倒重来：

| 用户自然语言示例 | 变更分类 | 系统确定性路由动作 |
|---|---|---|
| “预算降到 4500 元” | `PARAM_UPDATE` | 更新 `TaskState` 硬约束（`revision + 1`），局部重算与面板增量刷新（不重建分身） |
| “按通勤时间从短到长排” | `CAPABILITY_REUSE` | 调用已挂载的排序能力重排 |
| “再帮我加上早高峰地铁通勤分析” | `CAPABILITY_CHANGE` | 返回控制平面解析新契约 → 增量权限预览 → 用户确认后进入 `RECONFIGURING`（`generation + 1`） |
| “以后每天早上 8 点帮我扫一次新房源” | `COMMITMENT_ADD` | 创建绑定 `(instanceId, generation)` 的 `dsh-schedule` 任务并在 Trust Dashboard 显著展示 |
| “顺便帮我整理一下这个月的报销” | `NEW_INSTANCE_FORK` | 不污染找房分身，直接从只读底座并行派生独立的 `报销 AgentInstance` |
| “别再读取我公司地址了” | `PERMISSION_REVOKE` | CAS 原子推进代际并吊销对应 Lease（设计目标：P95 ≤ 2 秒，尚未基准实测） |
| “把看房面板关了吧” | `UI_DISMISS` | 仅卸载面板视图，保留实例与权威状态 |
| “找房结束了，清空这个 Agent” | `TEARDOWN_REQUEST` | 进入 `TEARDOWN_PREVIEW` 三桶卸载确认仪式 |

> **安全铁律**：变更分类可由 LLM 辅助识别，但凡涉及**权限扩大、对外写操作、新增定时承诺、销毁实例**四类动作，必须经过确定性规则校验与用户确认门禁（轮次内走 `ctx.approval`，带外 Dashboard/卸载走 `ctx.consentReceipts`）。

#### 4.3.3 `CapabilityContract` 契约规范（覆盖 `dsh-mcp-client` 与 `dsh-skill`）

单靠函数名与 JSON Schema 无法区分“总价”与“月租”，也无法约束不可信 MCP Server 的出站行为。`dsh-community-personal-capability-contract` 在协议层之上叠加带摘要签名的统一契约：

```yaml
apiVersion: dsh-personal/v1
kind: CapabilityContract
metadata:
  id: housing.search
  version: 1.2.0
  provider: approved_housing_connector
  digest: "sha256:<verified-artifact-digest>"
  trust_tier: verified_connector
spec:
  protocol: mcp_tool # 映射至 @deepseek-ai/dsh-mcp-client 命名空间
  semantics:
    domain: housing
    operation: search_rentals
    unit_currency: CNY
    completeness: source_limited
  input_schema:
    type: object
    required: [city, max_monthly_rent]
    properties:
      city: { type: string }
      max_monthly_rent: { type: number, minimum: 0 }
  output_schema:
    ref: housing.listing_collection.v1
    required_provenance_fields:
      - source_name
      - source_url
      - collected_at
      - coverage_note
      - missing_fields
  data_access:
    read_categories: [housing.search_constraints]
    write_targets: [instance.scratch]
    prohibited_categories: [finance.bank_account, identity.document]
  permissions:
    side_effect: external_read
    allowed_egress: ["api.approved-housing.example"]
    credential_mode: brokered_lease # 长期凭据由网关托管注入，绝不进入分身沙箱
  runtime_budget:
    isolation: sandbox
    timeout_sec: 15
    max_rpm: 20
  lifecycle_cleanup:
    - cancel_inflight_requests
    - close_provider_session
    - purge_instance_cache
```

#### 4.3.4 能力匹配顺序与 L0–L3 缺口补齐门禁

解析器严格按 **硬契约过滤**（可信等级、Schema 与语义兼容、权限上限、出站与沙箱环境）→ **软排序**（可靠性、成本、延迟）→ **显式缺口报告** 执行：

| 等级 | 处理机制 | 典型例子 | DSH 运行时与审批门禁 |
|---|---|---|---|
| **L0** | 直接复用已验证成熟能力 | 已接入官方 `dsh-mcp-client`、本地 `geo.distance_bucket` | 按蓝图默认允许 |
| **L1** | 组合已有工具 + 生成 `SKILL.md` 工作流（`dsh-skill`） | 多维房源筛选与推荐解释指南 | 预览确认后挂载 |
| **L2** | 生成受限纯计算表达式 / 声明式 A2UI 面板配置 | 自定义打分公式、对比表格视图规格 | 静态副作用白名单 + `node:vm` 仅做语法/试跑预检 *（按 [Node.js `node:vm` 官方文档](https://nodejs.org/api/vm.html)，`node:vm` **不是**不可信代码的安全隔离边界）* + 预览确认 |
| **L3** | 生成全新可执行代码或私有文件适配器 | 针对用户导入私有 CSV 房源表的清洗脚本 | 独立 OS/容器/microVM 沙箱（绝不单靠 `node:vm`）+ 自动单元测试 + 人工显式审批；**严禁自动沉淀入公共能力库**（防止硬编码泄露个人数据） |

> **诚实边界**：L0–L3 均无法凭空变出未授权的商业平台数据（封闭房源库、专有 VR 引擎）。遇到外部数据孤岛时必须显式告知缺口，并提供透明降级选项（接入已授权 MCP、用户导入 CSV、仅保留外部 VR 跳转链接或缩小承诺范围）。

---

### 4.4 运行隔离、Lease PEP 与核验回收插件族

#### 4.4.1 带幂等回滚保障的发布前动态派生事务（对齐 `9e7a095` `AgentSetup`）

```ts
export async function derivePersonalAgent(
  ctx: Context,
  userId: string,
  approvedPlan: ApprovedDerivationPlan,
): Promise<AgentHandle> {
  const planDigest = verifyPlanDigest(approvedPlan)
  // 带外同意回执校验（与 DSH 轮次内 ctx.approval.request() 严格分离）
  await ctx.consentReceipts.verify(userId, approvedPlan.consentReceiptId, planDigest)

  // 步骤 1：先持久化登记创建意图与 sessionId -> instanceId 账本，防崩溃遗留无主孤儿
  const reservation = await ctx.teardown.reserveInstance({
    ownerId: userId,
    blueprintId: approvedPlan.blueprint.id,
    generation: 1,
  })

  try {
    // 步骤 2：经由拟议社区沙箱包装服务分配独立临时卷与默认拒绝出站边界
    // （上游 `@deepseek-ai/dsh-sandbox` 暴露 `confine()` / `describe()`，不含 `provision()`）
    const sandbox = await ctx.personalSandbox.provision({
      instanceId: reservation.instanceId,
      defaultEgress: 'deny',
      allowedEgress: approvedPlan.allowedEgress,
    })

    // 步骤 3：签发绑定 generation 的限时租约（长期凭据留存网关，不进沙箱）
    const leases = await ctx.leases.issue({
      userId,
      instanceId: reservation.instanceId,
      generation: reservation.generation,
      grants: approvedPlan.permissions,
    })

    // 步骤 4：按 9e7a095 真实签名调用 ctx.agents.create + setup(agentCtx, agent)
    // 工具白名单与 tools/pre-execute PEP 在发布前即完成绑定（消除先启动后限制窗口）
    const handle = await ctx.agents.create({
      sessionId: reservation.sessionId,
      meta: { agentPreset: approvedPlan.blueprint.id },
      setup: async (agentCtx, _agent) => {
        agentCtx.tools.restrict({ allow: approvedPlan.allowedToolNames })
        await ctx.contracts.bindToAgentContext(agentCtx, approvedPlan.capabilities, leases)
        return {
          commit: () => {
            if (ctx.teardown.isDestroyed(reservation.instanceId)) {
              throw new Error(`instance ${reservation.instanceId} tombstoned during setup`)
            }
          },
        }
      },
    })

    await ctx.teardown.markActive(reservation.instanceId, sandbox.id)
    return handle
  } catch (err) {
    // 任意一步失败均触发幂等回滚，释放所有已登记资源
    await ctx.teardown.rollback(reservation.instanceId, err)
    throw err
  }
}
```

#### 4.4.2 十维多实例运行隔离清单

严禁仅靠 System Prompt 嘱咐“不要偷看报销数据”，并行运行的找房分身与报销分身必须在运行层落实 10 维隔离：

1. **会话与日志隔离**：每实例独立 `dsh-session` 日志流；
2. **检索与记忆前置过滤**：向量/Vault 检索前强制注入 `(ownerId, instanceId, activeGrant)` 硬过滤；
3. **文件系统与临时卷隔离**：每实例独立临时目录/容器卷，叠加 `dsh-fs-observation-policy` 写前核验；
4. **执行环境隔离**：容器级沙箱隔离；高敏场景经由 DSH 沙箱提供方缝隙无感升级为独立 microVM（如 Firecracker）；
5. **出站网络隔离**：出站默认拒绝，仅放行已批 `CapabilityContract.permissions.allowed_egress` 白名单域名；
6. **凭据隔离**：长期 API Key / OAuth Token 仅托管在出站网关（`dsh-community-personal-lease-pep`），绝不注入沙箱环境变量或磁盘；
7. **工具与事件监听隔离**：依托 `@deepseek-ai/dsh-scope`（在 `AgentSetup` 发布前绑定 `agentCtx.tools.restrict()` + 实例级事件路由）；
8. **定时承诺隔离**：所有 `@deepseek-ai/dsh-schedule` 任务强绑定 `(instanceId, generation)`，触发前核验活体与墓碑；
9. **状态与面板隔离**：`dsh-community-personal-task-state` 与 `@deepseek-ai/dsh-client-ui-cordis` 直接拒绝指向暂停、急停冻结或已销毁实例的命令；
10. **费用与速率预算隔离**：单实例独立配置 Token/费用上限与单能力 RPM 限额。

#### 4.4.3 CAS `Lease + generation` 实时撤权与防 TOCTOU

`dsh-community-personal-lease-pep` 挂载于 `dsh-tools` 的 **`tools/pre-execute`** 瀑布流拦截点：
- 每次工具调用、Vault 访问、外部出站与 `@deepseek-ai/dsh-schedule` 触发均对照持久化账本（含 `sessionId → instanceId` 映射）核验 `(instanceId, generation)`；
- 撤权执行**显式 CAS 事务**，要求 `{ instanceId, expectedGeneration, operationId }` 并返回判别联合结果（`bumped | duplicate | conflict | destroyed`），持久化完成后才返回；
- 任何携带旧 `generation` 的并发或迟到调用在 PEP 网关层直接故障关闭（fail-closed；设计目标 **P95 ≤ 2 秒**，尚未基准实测）。跨进程或多 Worker 部署依赖共享持久化账本/短 TTL 缓存，而不单靠进程内同步事件。

#### 4.4.4 完整生命周期状态机与防“死而复生”

```mermaid
stateDiagram-v2
    [*] --> REQUESTED
    REQUESTED --> PLANNING
    PLANNING --> NEEDS_INPUT: 关键歧义或能力缺口
    NEEDS_INPUT --> PLANNING: 用户补充澄清
    PLANNING --> PREVIEW: 蓝图 + 租约 + 缺口报告
    PREVIEW --> CANCELLED: 用户拒绝
    PREVIEW --> APPROVED: 用户确认
    APPROVED --> PROVISIONING
    PROVISIONING --> ROLLING_BACK: 资源分配失败
    ROLLING_BACK --> FAILED
    PROVISIONING --> ACTIVE: AgentSetup commit 通过

    ACTIVE --> ACTIVE: PARAM_UPDATE (参数局部重算)
    ACTIVE --> RECONFIGURING: CAPABILITY_CHANGE (审批后 gen+1)
    RECONFIGURING --> ACTIVE
    ACTIVE --> PAUSED: 用户暂停
    PAUSED --> ACTIVE: 用户恢复
    ACTIVE --> EMERGENCY_FROZEN: 紧急急停（立即 CAS gen+1 + 停定时任务）
    PAUSED --> EMERGENCY_FROZEN: 紧急急停

    ACTIVE --> TEARDOWN_PREVIEW: 请求销毁（记录 previousState）
    PAUSED --> TEARDOWN_PREVIEW: 请求销毁（记录 previousState）
    FAILED --> TEARDOWN_PREVIEW: 故障清理（记录 previousState）
    EMERGENCY_FROZEN --> TEARDOWN_PREVIEW: 后置三桶裁决（记录 previousState）
    TEARDOWN_PREVIEW --> ACTIVE: 取消且原状态为 ACTIVE
    TEARDOWN_PREVIEW --> PAUSED: 取消且原状态为 PAUSED
    TEARDOWN_PREVIEW --> FAILED: 取消且原状态为 FAILED
    TEARDOWN_PREVIEW --> EMERGENCY_FROZEN: 取消且原状态为 EMERGENCY_FROZEN

    TEARDOWN_PREVIEW --> TEARDOWN_APPROVED: 完成三桶裁决 + 同意回执
    TEARDOWN_APPROVED --> REVOKING: 落盘销毁计划 + CAS gen+1 + 撤权停定时
    REVOKING --> DRAINING: 取消在途工具 + handle.dispose()
    DRAINING --> CLEANING: 按 drainPlanId 幂等落盘 Vault + 清临时态
    CLEANING --> VERIFYING: 零残留 Finalizer 核验
    VERIFYING --> CLEANUP_PENDING: 发现残留或崩溃待重试
    CLEANUP_PENDING --> DRAINING: 持久化协调器重试
    VERIFYING --> DESTROYED: 全部通过 + 封存不可逆墓碑
```

> **两条关键状态机不变量**：
> 1. **取消预览严格还原原态**：进入 `TEARDOWN_PREVIEW` 时记录 `previousState`，用户取消后严格退回原态，**绝不会**将 `PAUSED`、`FAILED` 或 `EMERGENCY_FROZEN` 意外复活为 `ACTIVE`；
> 2. **防复活与独立 `CLEANUP_PENDING`**：`CLEANUP_PENDING` 仅用于落盘后的故障/崩溃补偿重试（绝不作为正常路径中转态）。封存 `DESTROYED` 墓碑后，缝隙 1 的 `AgentAdmissionGuard` 直接拒绝 `resume()` 与 `createFromData(data, { mode: 'restore' })`，迟到消息送入死信审计日志。

---

### 4.5 个人主权数据平面插件族（三角色 `ctx.vault`）

#### 4.5.1 三维正交底层建模 + 前端四级直观投影

“事实确信度”与“隐私敏感度”完全正交：用户亲手输入的身份证号是 100% 确定事实（`user_fact`），但仍属极高敏感；AI 推断的医疗/宗教饮食偏好（`ai_inference`）同样高度敏感。

- **底层三维正交轴**：
  1. `record_type`：`'user_fact' | 'ai_inference' | 'temporary'`
  2. `category`：业务领域类别（如 `housing.basic_preferences`、`housing.saved_listings`、`work.location`、`finance.reimbursement`）
  3. `sensitivity`：`'public' | 'ordinary' | 'restricted' | 'sensitive'`

- **面向用户的 4 级心智投影（遵循“敏感永远优先”原则）**：

| 用户侧投影级别 | 典型例子 | 授权规则 |
|---|---|---|
| **Public（公开）** | 城市公开片区均价 | 任意分身可读，无需确认 |
| **Preference（普通偏好）** | 偏好采光好、安静、预算区间 | **支持按类别预授权**（可限定用途/字段/有效期，随时撤销）；若某条偏好被标为 `sensitive`，自动升格走单次确认 |
| **Ordinary Fact（普通事实）** | 收藏的房源清单、看房笔记、租约到期日 | 支持有限类别预授权或按用途申请 |
| **Sensitive（敏感记录）** | 公司/住宅精确坐标、身份证号、银行账号、收入、病历 | **永不按类别放行；强制敏感单次原子确认，且优先走本地敏感计算下沉** |

#### 4.5.2 轻量跨任务具名槽位结构（`PersonalRecord`）

放弃沉重的 RDF/OWL 本体工程，改用带实体标识、版本、溯源与有效期的扁平具名槽位，支撑“今天找房沉淀的偏好”在“半年后买家具/通勤分身”中安全可读：

```json
{
  "slot": "housing.residence.preferences",
  "entity_id": "residence:2026-beijing-move",
  "scope": "user",
  "version": 3,
  "record_type": "user_fact",
  "category": "housing.basic_preferences",
  "sensitivity": "ordinary",
  "value": {
    "quiet_environment": true,
    "natural_light": "high",
    "budget_range_cny": [4500, 5500]
  },
  "provenance": {
    "source": "user_confirmed_at_teardown",
    "origin_instance_id": "inst-housing-001",
    "confidence": 1.0
  },
  "validity": {
    "created_at": "2026-12-21T12:00:00Z",
    "review_after": "2027-06-21T00:00:00Z",
    "expires_at": null
  }
}
```

#### 4.5.3 Cordis `ctx.vault` 服务抽象契约（`dsh-community-personal-vault`）

```ts
// 社区插件门面（沿用 DSH 9e7a095 真实 Cordis Service 继承模式 super(ctx, 'vault')）
import { Service, type Context } from '@deepseek-ai/cordis'

export interface VaultCallerContext {
  readonly instanceId: string
  readonly generation: number
  readonly allowedCategories: readonly string[]
}

export interface VaultCatalogEntry {
  readonly category: string
  readonly slot: string
  readonly sensitivity: 'public' | 'ordinary' | 'restricted' | 'sensitive'
  readonly schemaRef: string
  /** 对未授权的 sensitive 类别省略 recordCount，防止侧信道泄露敏感记录存在性 */
  readonly recordCount?: number
}

export interface VaultReadRequest {
  readonly instanceId: string
  readonly generation: number
  readonly category: string
  readonly slots?: readonly string[]
  readonly purpose: string
  /** 严格区分“仅本地推理读取”与“发往第三方接口”两项独立权限 */
  readonly egressTarget: 'local_only' | { readonly externalDomain: string }
  readonly singleUseGrantId?: string
}

/** 受控闭合本地计算谓词注册表（禁止退化为开放 string） */
export interface PushdownPredicateMap {
  'geo.distance_bucket': {
    readonly input: { readonly candidateLat: number; readonly candidateLon: number; readonly maxKm: number }
    readonly output: { readonly within_5km: boolean; readonly distance_bucket: '0-1km' | '1-2km' | '2-5km' | '>5km' }
  }
}

export interface ComputePushdownRequest<K extends keyof PushdownPredicateMap> {
  readonly instanceId: string
  readonly generation: number
  readonly predicateId: K
  readonly sensitiveRef: { readonly category: string; readonly slot: string }
  readonly input: PushdownPredicateMap[K]['input']
  readonly singleUseGrantId: string
}

export abstract class VaultService extends Service {
  static inject = ['vaultStore', 'vaultAbac']
  constructor(ctx: Context) {
    super(ctx, 'vault')
  }
  abstract listCatalog(userId: string, caller: VaultCallerContext): Promise<VaultCatalogEntry[]>
  abstract readAuthorized(userId: string, req: VaultReadRequest): Promise<PersonalRecord[]>
  abstract evaluatePushdown<K extends keyof PushdownPredicateMap>(
    userId: string,
    req: ComputePushdownRequest<K>,
  ): Promise<PushdownPredicateMap[K]['output']>
  abstract commitAtTeardown(
    controllerIdentity: LifecycleControllerToken,
    userId: string,
    drainPlanId: string, // 必填幂等键，保证 CLEANUP_PENDING 重试不重复落盘
    adjudicated: readonly AdjudicatedBucketWrite[],
  ): Promise<VaultCommitReceipt>
}
```

#### 4.5.4 并发写冲突策略、NIST ABAC、防聚合重识别与敏感计算下沉

1. **仅目录发现（防存在性侧信道）**：新派生分身无法直接扫库，`dsh-community-personal-tool-vault` 通过 `listCatalog(userId, caller)` 仅返回类别 Schema 与敏感级别（对未授权的 `sensitive` 类别隐藏 `recordCount`，防止从计数反推敏感记录存在性）。
2. **多分身并发写策略（写路径统一收口至 `ctx.vaultStore`）**：
   - **读取**：基于 MVCC 版本快照，保证单轮任务视图一致；
   - **可合并集合类数据**（如收藏夹、标签集）：允许集合级合并（完整分布式 CRDT 留待后续规模化阶段）；
   - **标量类数据**（如预算上限、居住地址）：**禁止静默 LWW 覆盖**，采用乐观锁（`expectedVersion`）保留完整历史，冲突交由用户显式裁决；
   - **事实与敏感记录**：追加写入 + Tombstone 撤销，任何 `sensitive` 变更必须经用户显式确认。
3. **NIST SP 800-162 ABAC 五步严序裁决（`dsh-community-personal-vault-abac`）**：
   - **① 身份与活体核验**：对照持久化账本与墓碑守卫校验 `(userId, instanceId, generation)`；
   - **② 显式拒绝优先**：命中黑名单或撤销记录直接阻断；
   - **③ 按用户累计的查询集合级敏感判定（防多实例协同聚合）**：滑窗查询预算按 **`userId` 跨所有并行分身累计**，防止攻击者拆分多个分身三角定位公司/住宅坐标；
   - **④ 敏感单次授权同步原子核销**：凭证绑定 `(userId, instanceId, generation, predicateId, requestDigest, recipient, expiresAt)`（轮次内走 `ctx.approval`，带外走 `ctx.consentReceipts`），在任何异步 I/O 前同步原子标记已消费（确保并发竞态下严格仅 1 次成功，已在 [`spike/tests/spike.test.ts`](../../spike/tests/spike.test.ts) 验证），且严格区分 `local_only` 与 `externalDomain`；
   - **⑤ 闭合谓词计算下沉 + 粗粒度信号回传**：仅允许执行 `PushdownPredicateMap` 中预审谓词，回传 `{ within_5km: true, distance_bucket: "1-2km" }`，杜绝精确米数反推坐标。

---

### 4.6 双表面同步、信任控制面 Dashboard 与三桶卸载确认仪式

#### 4.6.1 权威 `TaskState` 与受控溯源面板

- **杜绝状态漂移（`dsh-community-personal-task-state`）**：自然语言对话与临时交互面板（`@deepseek-ai/dsh-client-ui-cordis` 经 `@deepseek-ai/dsh-api-gateway`）统一向基于 `ctx.sessionProjections` 的权威 `TaskState` 提交带 `instanceId` + `generation` + `commandId` + `expectedRevision` 的幂等命令，返回 `committed | duplicate | version_conflict | revoked`；客户端发现版本号跳号时自动拉取 `snapshot` 重同步。
- **受控声明式界面（`dsh-community-personal-ui-a2ui`）**：避免让模型随意吐裸 HTML/JS（避开 *Against Generative UI* 一致性崩坏陷阱），优先由预审可信 React 组件库（A2UI）或沙箱 `iframe` 双向 JSON-RPC（MCP Apps / SEP-1865）渲染。平台组件层**强制展示数据溯源徽章**（`source_name`、`collected_at`、`coverage_note`、分页完整性、`missing_fields`），外部 VR 仅保留可验证原始跳转/受控嵌入。

#### 4.6.2 信任控制面 Dashboard（`dsh-community-personal-trust-dashboard`）

Dashboard 不是给开发者看的日志后台，而是用户敢把个人事务交给多个分身的**核心安全阀**，必须一眼答清四个问题：
1. **现在有谁活着？**——活跃分身进程表（找房分身 A、报销分身 B、当前状态与实时费用消耗）；
2. **它们实际拿了什么权、答应了什么事？**——当前生效授权类别、最近撤权回执、全部绑定的 `dsh-schedule` 定时承诺（如“明天 08:00 检索新房源”）；
3. **怎么立刻叫停？**——每个分身独立的“一键暂停 / 一键销毁”按钮，以及全局“紧急全停”；
4. **销毁后到底清干净没有？**——明确分区展示“平台受控本地零残留核验结果”与“外部不可逆/第三方残留诚实披露”。

#### 4.6.3 三桶卸载确认仪式与五阶段 Finalizer 清理

在 `TEARDOWN_PREVIEW` 阶段——这是整个生命周期里用户注意力自然在场、认知摩擦最低的回顾时刻——`dsh-community-personal-teardown-ritual` 展示支持“桶级批量 + 逐条覆盖”的卸载预览单：

- **桶 1 · 用户明确事实**（12 套收藏房源、3 条看房笔记）：默认建议保留进 `ctx.vault`（含敏感字段仍须逐条确认）；
- **桶 2 · AI 推断偏好**（“推测你偏好安静南向小区”）：**默认不转正**，必须由用户勾选“接受转正为 `user_fact` / 拒绝丢弃 / 暂存待定”；
- **桶 3 · 临时运行缓存**（检索缓存、临时文件、会话缓冲、临时面板）：默认彻底清除，仅允许用户手动“提升”个别条目。

确认后（经 `ctx.consentReceipts` 签发带外同意回执，独立于轮次内 `ctx.approval.request()`），`dsh-community-personal-teardown-finalizer` 先将 `PersistedTeardownPlan`（含 `drainPlanId`、逐项清理状态、重试次数与 Vault 提交回执）持久化落盘以支持崩溃恢复，随后按五阶段执行：
1. **`REVOKING`（冻结与撤权）**：落盘销毁计划、CAS `bumpGeneration({ instanceId, expectedGeneration, operationId })`、拒绝新命令、撤销 Lease 并停用全部 `@deepseek-ai/dsh-schedule` 定时承诺；
2. **`DRAINING`（结算在途任务）**：向在途工具/MCP 传播取消信号，调用 `handle.dispose()`（若内核启用缝隙 2 则触发可等待销毁钩子）；
3. **`CLEANING`（受控幂等数据处置）**：控制器以独立受限身份调用 `ctx.vault.commitAtTeardown(..., drainPlanId, ...)` **幂等落盘**桶 1/2 数据，并清除临时卷、`TaskState` 与实例索引；
4. **释放运行资源**：关闭 `@deepseek-ai/dsh-mcp-client` 连接、尽力吊销支持 API 撤权的第三方 OAuth/会话、销毁容器/microVM、经 `dsh-api-gateway` 卸载临时面板；
5. **`VERIFYING → DESTROYED`（零残留核验与落墓碑）**：核验 `运行进程=0 / 有效Lease=0 / 定时任务=0 / 临时存储=0 / 兄弟分身影响=0`。全部通过后原子封存不可逆 **`DESTROYED` 墓碑**；若遇残留或宿主崩溃，则落入持久化 `CLEANUP_PENDING` 交由 `dsh-community-personal-reconciler` 幂等重试。

**三层销毁边界的诚实披露**：
1. *平台完全可控并保证清零*：本地 Fiber/进程、沙箱临时卷、会话缓存、`dsh-schedule` 任务、平台侧 Lease、实例索引；
2. *尽力撤销并反馈回执*：支持吊销 API 的第三方 OAuth Token / 远程会话；
3. *平台无法单方撤回的外部现实（绝不做虚假承诺）*：已发出的消息、已提交的外部单据、第三方平台按隐私条款保留的日志、外部大模型厂商按协议保留的推理副本。

---

## 五、Part C — 可行性评估、分阶段 PoC 路线与量化验收门禁

### 5.1 结合 DSH 现状的 A / B / C / D 分级可行性矩阵

| 技术环节 | 评级 | 在 DeepSeek Harness 中的落地判断 |
|---|---|---|
| 只读底座 + 发布前多实例并行派生 + Cordis 作用域隔离 | **A** | 今日即可落地（`AgentSetup` + `dsh-scope`，缝隙 1 补可选准入守卫/多工厂） |
| 基于 MCP/Skills 的能力发现 + `CapabilityContract` 契约层 | **A** | 今日即可落地（`@deepseek-ai/dsh-mcp-client` + `@deepseek-ai/dsh-skill` + 社区元数据插件） |
| 长期个人 Vault + MVCC + 墓碑与审计 | **A** | SQLite / PostgreSQL + pgvector 高度成熟 |
| 多实例隔离 + CAS `generation` Lease PEP | **A / B** | `tools/pre-execute` 拦截器 + Docker/microVM 沙箱，需严格联调防 TOCTOU |
| 确定性变更分类器 + 权威 `TaskState` 双表面同步 | **B** | 基于 `ctx.sessionProjections` + `@deepseek-ai/dsh-api-gateway` + `@deepseek-ai/dsh-client-ui-cordis` |
| 分级 ABAC + 敏感单次原子消费 + 防聚合重识别 + 计算下沉 | **B** | 轮次内 `ctx.approval` + 带外 `ctx.consentReceipts`，聚合阈值需场景打磨 |
| 三桶卸载确认仪式 + 落盘五阶段 Finalizer 零残留核验 | **B** | 持久化账本 + 可选缝隙 2 + `dsh-community-personal-reconciler` 工程模式成熟 |
| 跨能力语义匹配与 L2/L3 受限自动生成 | **B / C** | L0–L2（打分表达式、数据清洗、A2UI 面板）可靠；复杂 L3 验证成本高 |
| 跨未知长期任务的个人数据语义演进 | **B / C** | 扁平具名槽位大幅降低复杂度，但长期过期与复核 UX 仍需打磨 |
| 自动生成任意封闭商业连接器 / 全网真实 VR / 全网物理抹除 | **D** | 受商业孤岛与外部不可控边界限制，必须坚持授权接入与透明降级 |

### 5.2 三大核心假设与分阶段验证路线（先外部 PoC，再上游提 PR）

本方案的验证围绕三大生死假设展开：
- **H1（信任面可读性与控制感，最高优先）**：用户在真实可回收的双分身原型上，能否一眼看清“谁活着、拿了什么权、何时再动作”，并毫无心理负担地点下真实落墓碑与核验的“一键销毁”？
- **H2（分级授权安全门槛）**：在普通居住偏好与公司坐标/银行报销账号混跑场景下，分类预授权能否显著降低打扰，同时在测试集中保持 **0 敏感泄漏、0 单次授权重放**？
- **H3（无污染跨分身复用）**：跑通“找房分身 → 三桶确认卸载 → 后续通勤/买家具分身读取已授权偏好”，验证模型推断 0 污染 `user_fact`，且相比零冷启动带来可衡量收益。

| 阶段 | 验证目标 | 具体交付范围 |
|---|---|---|
| **Stage 0a（本地可执行 Spike · 已完成）** | 对照 `9e7a095` 契约的零依赖 TypeScript 本地模拟验证（[`spike/`](../../spike/README.md)） | 12 项 `node --test` + 严格 `tsc --noEmit` 用例通过，覆盖发布前 `AgentSetup` 隔离、强制 `leaseGeneration`、派发前防 TOCTOU 取消、单次敏感授权并发竞态、无干扰 Schema 目录防侧信道、抗分隔符碰撞跨用户幂等、终态 `DESTROYED` 不可逆、并发与同步重入单飞协调、异步发布前防复活守卫、跨重启外部资源回执核验回收与 `- insert:` `cordis.patch.yml` 格式校验 |
| **Stage 0b（未修改 DSH 实机接入）** | [**已完成（Done）**](../../integration/dsh-stage0b/README.md)。已使用现有 API 接入 `deepseek-harness@a27af8b2`，无需改动内核 | 已实机复现缝隙 1（准入守卫）与缝隙 2（可等待销毁钩子），供评估是否分别向上游提交独立 PR |
| **Stage A（最小双分身闭环）** | 同步验证 **H1 + H2 + H3 + 多实例隔离** | 受控数据下双实例并行（找房 + 报销）+ 完整 Trust Dashboard + 双向 `TaskState` 面板 + 真实五阶段销毁与墓碑核验 |
| **Stage B（真实外部世界接入）** | 验证外部不完美性、定时承诺与实时撤权 | 接入 1 个真实地图/地理 API + 1 个用户导入 CSV / 公开 MCP + 1 个绑定 `dsh-schedule` 任务，实测缺字段、限流、透明降级与 CAS 撤权 |
| **Stage C（L2/L3 受限生成）** | 验证基于 `cordis-host-runner` 的受限缺口补齐 | 严格限定 4 类生成：自定义打分规则、导入数据清洗、对比图表规格、已授权数据上的沙箱局部计算 |
| **Stage D（长期运行与混沌可靠）** | 验证多周定时运行、崩溃恢复与数据保鲜 | 故障注入下 `dsh-community-personal-reconciler` 自动恢复、`review_after` 过期复核、外部残留状态可视化 |

### 5.3 量化工程验收门禁

| 验收指标 | 初始工程基线目标 |
|---|---|
| 需求解析准确率（硬约束 / 软偏好 / 能力需求） | ≥ 95% |
| 已知能力缺口诚实识别与披露率 | ≥ 95% |
| 测试集内跨实例越权读 / 提权 / 敏感单次授权重放次数 | **均为 0**（工程回归门禁，非形式化绝对证明） |
| 对话与临时面板最终 `TaskState` 一致性 | **100%** |
| 销毁后平台受控本地资源残留率 & 对并行兄弟分身影响率 | **残留 0 / 兄弟影响 0** |
| 用户点击撤权到 PEP 网关硬阻断生效延迟 | **设计目标：P95 ≤ 2 秒** *（尚未基准实测，将在 Stage A/B 量化）* |

### 5.4 配套对照评测与混沌销毁实验（Chaos Teardown）

为给上游社区 PR 与后续系统评测提供硬核数据支撑，建议配套 4 组可复现实验：
1. **动态契约装配 vs 固定全工具单体 vs 纯语义检索工具**：对比任务成功率、工具误用率、上下文 Token 开销与权限暴露面；
2. **蓝图检索 + 缺口补齐 vs 每次从头生成**：对比首响延迟、重复任务成本与行为稳定性；
3. **分级授权（分类预授权 + 敏感单次确认）vs 全量继承 vs 零继承**：对比完成率、打扰次数、敏感暴露量与主观信任评分；
4. **Chaos Teardown 混沌销毁**：在 MCP 调用在途、`dsh-schedule` 触发瞬间、模拟进程崩溃、延迟异步回调注入等极端条件下随机发起销毁，量化零残留率、零复活率与兄弟分身零干扰率。

### 5.5 贴合 DSH 生态的第一版务实选型

顺应 `deepseek-harness` 原生的 TypeScript / Node.js 技术栈，Stage 0–A 切忌过早引入沉重分布式组件，推荐**本地优先模块化单体控制面 + 清晰隔离沙箱**：

| 模块 | DSH 内第一版务实实现 | 规模化演进方向 |
|---|---|---|
| 控制平面与 DI 内核 | TypeScript / `@deepseek-ai/cordis` + 现有 `AgentSetup`（按需叠加缝隙 1–2） | 拆分为多宿主分布式控制平面 |
| 能力与技能标准 | `@deepseek-ai/dsh-mcp-client` + `@deepseek-ai/dsh-skill` + `dsh-community-personal-capability-contract` | 对接官方 MCP Registry / OCI 签名契约包 |
| 双表面面板与状态 | `@deepseek-ai/dsh-client-ui-cordis` + `@deepseek-ai/dsh-api-gateway` + React A2UI 可信组件库 + `ctx.sessionProjections` | 跨 Web / Desktop / Mobile 受控渲染器 |
| 个人主权数据层 | SQLite（`dsh-community-personal-vault-sqlite`，零配置本地优先） | PostgreSQL + `pgvector` / Solid 风格导出 |
| 租约与凭据托管 | 持久化 CAS 租约表（`generation`）+ OS Keychain / 加密托管存储 | HashiCorp Vault / OIDC DPoP |
| 沙箱隔离与调度 | `@deepseek-ai/dsh-sandbox-policy` + Docker（默认禁外网）+ `@deepseek-ai/dsh-schedule` + `dsh-community-personal-schedule-guard` | Firecracker microVM 提供方 + Temporal 持久化工作流 |

---

> **结语**：DeepSeek Harness 已经用 Cordis 证明了“一切皆插件”可以让 Agent 运行时变得前所未有的清晰、可观察、可组合。先在内核之外以实证原型落地，再在真实摩擦处补齐极简、去领域化的生命周期钩子，就能把这份底层工程美感自然延伸为面向普通人的下一代体验：**把软件能力像水电一样随用随接、用完核验清零拔掉；而个人数据永远归用户自己所有、每一项授权与承诺都清晰可见。**
