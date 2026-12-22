# 技术 RFC：基于 DeepSeek Harness 的可撤销按需个人 Agent 架构与插件体系详细设计（`dsh-personal-bundle`）

> **文档状态**：架构提案草案 / 社区 RFC  
> **日期**：2026 年 12 月 22 日  
> **配套精简投递版（3 分钟速读）**：[01-pitch-zh.md](./01-pitch-zh.md)  
> **英文完整版（可直接发 GitHub）**：[02-rfc-architecture-en.md](./02-rfc-architecture-en.md)  
> **原始可行性与架构基线**：[02-feasibility-and-architecture.md](../02-feasibility-and-architecture.md)  
> **目标运行时底座**：`deepseek-ai/deepseek-harness`（`@deepseek-ai/dsh-*` 与 `@deepseek-ai/cordis`）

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

- **Part A — `packages/core/*` 中的 4 个极简通用缝隙（Seams）**：在 `dsh-agent`、`dsh-tools`、`dsh-scope` 与 `dsh-session` 增加纯增量、100% 向后兼容的小型扩展点。不挂载上层插件时，DSH 行为与当前完全一致；且这 4 个缝隙对编码、多引擎热切换与企业级部署同样有直接收益。
- **Part B — 完整的上层可插拔插件栈（`@deepseek-ai/dsh-personal-bundle`）**：严格按 DSH 三角色解耦模式组织的 5 组插件域，通过 `cordis.yml` / `cordis.patch.yml` 无侵入叠在 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` 之上，无需 fork 内核。

### 0.3 非目标与五条不可触碰的架构红线

| 编号 | 架构红线 | 明确工程承诺 |
|---|---|---|
| **R1** | **隔离话术红线** | 共享 LLM 推理服务前提下，仅承诺**工具、数据、上下文、租约与执行沙箱隔离**，绝不虚承诺“模型级物理隔离”（除非为高敏分身单独配置隔离推理后端）。 |
| **R2** | **同意不可代理红线** | 跨类 Vault 访问、敏感读取/外发、外部写操作、新增定时承诺、销毁实例必须经用户通过 `dsh-user-approval` / Trust Dashboard 中介确认，分身永不得自我授权。 |
| **R3** | **推断不污染红线** | AI 推断偏好默认隔离在桶 2，**永不静默转正为 `user_fact`**，必须经卸载确认仪式或显式复核由用户裁决。 |
| **R4** | **自治必可刹红线** | 所有后台/定时承诺（`dsh-schedule`）严格绑定 `(instanceId, generation)`，在 Trust Dashboard 一眼可见，支持 CAS 原子撤权急停（目标 P95 ≤ 2 秒）。 |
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

## 二、与 DeepSeek Harness 真实代码库的精准映射

本方案不重复造轮子，直接对齐 `deepseek-ai/deepseek-harness` 现有包体系，明确区分 **直接复用**、**极简核心缝隙** 与 **新增上层插件**：

| 架构子系统 | DSH 现有对应包 | 集成策略 | 在 `dsh-personal-bundle` 中的职责 |
|---|---|---|---|
| 微内核 DI 与可逆副作用 | `@deepseek-ai/cordis` | **直接复用** | `Context`、`Service`、`inject`、`ctx.effect()`、`ctx.on()` |
| Agent 生命周期与句柄所有权 | `@deepseek-ai/dsh-agent` | **极简缝隙 1 & 2** | 多工厂/蓝图派生、`generation` 递增、墓碑守卫、多阶段 `dispose()` 钩子 |
| 实例级工具与事件隔离 | `@deepseek-ai/dsh-scope` | **极简缝隙 3** | 实例级 `ctx.tools.restrict()`、定向审批监听、透传 `(instanceId, generation)` |
| 工具执行管道与拦截器 | `@deepseek-ai/dsh-tools` | **极简缝隙 3** | `tool/before-execute` 瀑布流 PEP 执法、`CapabilityContract` 元数据校验 |
| 事件溯源存储与状态折叠 | `@deepseek-ai/dsh-session`、`session-persistence-*`、`session-projection` | **极简缝隙 4** | 只追加审计日志 + 带乐观锁版本的权威 `TaskState` 投影 |
| 人工审批与门禁 | `@deepseek-ai/dsh-user-approval` | **直接复用** | 故障关闭（fail-closed）审批链，承载预览确认、敏感单次放行与外部写审批 |
| 外部工具与渐进式技能 | `@deepseek-ai/dsh-mcp-client`、`@deepseek-ai/dsh-skill` | **元数据插件增强** | 叠加 `CapabilityContract`（溯源字段、出站白名单、`brokered_lease`、清理钩子） |
| 执行沙箱与文件守卫 | `@deepseek-ai/dsh-sandbox-policy`、`dsh-fs-observation-policy`、`sandbox-local` | **插件扩展** | 默认拒绝出站、每实例独立临时卷、无凭据沙箱（可无缝升级 Docker / microVM） |
| 定时任务与后台承诺 | `@deepseek-ai/dsh-schedule` | **`dsh-schedule-guard` 包装** | 将定时任务强绑定 `(instanceId, generation)` + 触发前墓碑核验 + Dashboard 展示 |
| 动态代码与界面扩展 | `packages/extensions/*`（`tool-cordis`、`cordis-host-runner`、`cordis-client-runner`、`client-ui-cordis`） | **L2/L3 生成器与 Dashboard 扩展** | 复用宿主机 `node:vm`/容器沙箱验证 L2/L3 缺口能力；浏览器端承载受控面板与信任中心 |
| 个人主权 Vault / ABAC / 计算下沉 | *（新增）* `dsh-vault-*` | **新增三角色插件族** | 独立于会话的个人主权数据层、分级 ABAC 授权引擎、本地敏感计算下沉 |
| 控制平面与卸载仪式 | *（新增）* `dsh-blueprint`、`dsh-change-classifier`、`dsh-teardown-*`、`dsh-trust-dashboard` | **新增上层插件族** | 需求四要素拆分、确定性路由、三桶卸载确认单、Finalizer 核验协调器 |

### 2.1 端到端三平面 × Cordis 分层架构总图

```mermaid
flowchart TB
    subgraph UI["用户交互与信任控制面 (Browser · packages/client + client-ui-cordis)"]
        Chat["统一自然语言入口"]
        Dash["dsh-trust-dashboard\n(活跃分身 · 生效租约与定时承诺 · 紧急全停 · 一键销毁)"]
        PanelA["临时面板 A：找房对比\n(受控 A2UI/MCP Apps + 强制数据溯源徽章)"]
        PanelB["临时面板 B：报销清单\n(受控结构化面板)"]
        RitualUI["dsh-teardown-ritual\n(三桶卸载确认单裁决界面)"]
        VaultUI["个人数据与授权中心"]
    end

    subgraph CP["控制平面插件族 (dsh-personal-bundle)"]
        ReqParser["需求四要素解析器\n(硬约束 / 软偏好 / 能力需求 / 验收边界)"]
        ChgCls["dsh-change-classifier\n(8 类确定性变更路由)"]
        CapReg["dsh-capability-contract\n(覆盖 MCP 与 Skills 的契约层)"]
        GapSyn["dsh-gap-synthesizer\n(L0-L3 补齐 · cordis-host-runner 沙箱)"]
        Gate["预览与用户确认门禁\n(复用 dsh-user-approval)"]
        LC["dsh-teardown-finalizer & dsh-reconciler\n(派生 · 重装配 · 五阶段核验回收)"]
    end

    subgraph RP["运行平面 (dsh-base + 核心缝隙 1-4)"]
        BaseImg["只读通用底座 Profile\n(@deepseek-ai/dsh-base)"]
        InstA["派生实例 A：找房分身\n(dsh-scope A · Session A · TaskState A · gen=1)"]
        InstB["派生实例 B：报销分身\n(dsh-scope B · Session B · TaskState B · gen=1)"]
        StateBus["dsh-task-state\n(基于 session-projection 的乐观锁状态与 AG-UI 事件)"]
        Sched["dsh-schedule + dsh-schedule-guard\n(绑定 instanceId + generation)"]
        PEP["dsh-lease-pep & 凭据托管出站网关\n(dsh-tools 瀑布流拦截器 · CAS generation 校验)"]
    end

    subgraph DP["个人数据平面插件族 (三角色 ctx.vault)"]
        DataProxy["dsh-tool-vault & dsh-vault-compute-pushdown\n(仅目录发现 · 本地敏感计算下沉)"]
        ABAC["dsh-vault-abac\n(分类预授权 · 敏感单次原子消费 · 防聚合重识别)"]
        Vault["dsh-vault-sqlite / dsh-vault-pg\n(MVCC · user_fact / ai_inference / temporary)"]
        Audit["不可逆墓碑账本与最小化审计日志"]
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

## 三、Part A — `packages/core/*` 中的 4 个极简非破坏性缝隙

以下 4 个缝隙均为**纯增量、低侵入、100% 向后兼容**的通用扩展点。不加载个人插件时，现有 `headless`、`web`、`sdk`、`acp` Profile 零影响。

### 3.1 缝隙 1（`packages/core/agent`）：命名/多工厂、实例 `generation` 与墓碑守卫

**现状摩擦**：`AgentRegistry.setFactory()` 当前为单次注册槽位，启动即由 `dsh-agent-loop` 独占（上游社区 Discussion `#7245` 亦讨论过该限制）；此外 `AgentRegistry.resume(sessionId)` 缺乏墓碑拦截，延迟外部回调或定时触发器可能意外复活已销毁实例。

**建议缝隙接口**：

```ts
// packages/core/agent/src/types.ts（增量扩展）

export interface AgentInstanceMeta {
  readonly instanceId: string
  readonly sessionId: string
  readonly blueprintId?: string
  readonly factoryName: string
  /** 单调递增生命周期代际号；撤权、重装配、销毁时原子递增 */
  readonly generation: number
}

export interface AgentTombstoneGuard {
  isDestroyed(instanceId: string): Promise<boolean> | boolean
  assertLive(instanceId: string, expectedGeneration?: number): Promise<void> | void
}

export interface AgentCreateOptions {
  factoryName?: string // 默认 'default'，完全向后兼容
  blueprintId?: string
  instanceId?: string
  metadata?: Record<string, unknown>
}

export interface AgentRegistry {
  // 保留既有 API，内部等价于 registerFactory('default', factory)
  setFactory(factory: AgentFactory): () => void

  // 增量：命名工厂注册（返回 Cordis 标准 disposer）
  registerFactory(name: string, factory: AgentFactory): () => void

  // 增量：墓碑守卫注册（多守卫按 fail-closed 叠加）
  registerTombstoneGuard(guard: AgentTombstoneGuard): () => void

  // 增量：原子推进 generation（即时失效旧 Lease，无需销毁实例）
  bumpGeneration(instanceId: string, reason: string): Promise<number>

  create(options?: AgentCreateOptions): Promise<AgentHandle>
  resume(sessionId: string, options?: AgentCreateOptions): Promise<AgentHandle>
}
```

**不变量**：
- 一旦注册 `AgentTombstoneGuard`，`resume()` 与所有入站路由在构造任何 Fiber/Session 前**必须**先核验 `isDestroyed(instanceId)`，从根上消灭惰性拉起导致的“死而复生”。
- `bumpGeneration()` 原子执行并同步广播 `agent/generation-bumped`，支撑 PEP 网关毫秒级失效旧租约。

### 3.2 缝隙 2（`packages/core/agent`）：可选多阶段 `dispose()` Finalizer 瀑布钩子

**现状行为**：`AgentHandle.dispose()` 执行确定性五步进程内退场（停循环 → 等协程退出 → 注销注册表 → 关闭会话写入 → 级联解开 Cordis 作用域）。

**缺口**：持有外部容器沙箱、第三方 OAuth 会话、`dsh-schedule` 定时任务或个人数据沉淀裁决的插件，需要可异步核验清理结果、并在清理未完成时诚实保留 `CLEANUP_PENDING` 的钩子。

**建议缝隙事件**：

```ts
// packages/core/agent/src/lifecycle.ts（Cordis 类型化事件增量）

export interface DisposeContext {
  readonly meta: AgentInstanceMeta
  readonly reason: 'user_teardown' | 'rollback' | 'emergency_stop' | 'host_shutdown'
  readonly approvedDrainPlanId?: string
  /** 参与核验的插件在此登记命名 Finalizer，全部通过后方可封存 DESTROYED 墓碑 */
  readonly finalizers: Set<string>
  readonly residueReport: TeardownResidueItem[]
}

export interface TeardownResidueItem {
  finalizer: string
  scope: 'platform_controlled' | 'third_party_best_effort' | 'external_irreversible'
  status: 'cleaned' | 'pending_retry' | 'irreversible_disclosed'
  detail: string
}

// Cordis 事件瀑布流（若无监听器则走零开销快速路径，与今日行为完全一致）：
// 1. 'agent/before-dispose'  (可拦截：未通过三桶确认时转入 TEARDOWN_PREVIEW)
// 2. 'agent/revoking'        (并行：CAS 推进 generation、吊销 Lease、停用定时承诺)
// 3. 'agent/draining'        (带超时并行：向在途工具/MCP 发取消信号，超时强杀沙箱)
// 4. 'agent/cleaning'        (串行：控制器以独立身份落盘桶 1/2 数据，清除临时卷与索引)
// 5. 'agent/verifying'       (并行：所有 Finalizer 核验本地零残留并写入 residueReport)
// 6. 'agent/disposed'        (终态：全部通过则落盘不可逆墓碑，否则停留在 CLEANUP_PENDING)
```

### 3.3 缝隙 3（`packages/core/tools` 与 `packages/core/scope`）：执行上下文透传 `(instanceId, generation)` 与契约元数据

在每次 `ctx.tools.execute()` 瀑布拦截管线中注入只读 `ToolExecutionMeta`，并允许工具定义附带可选 `ToolContractMeta`，使 `dsh-lease-pep` 无需 fork `dsh-tools` 即可实现零信任租约与出站域名执法：

```ts
export interface ToolContractMeta {
  contractId: string
  version: string
  trustTier: 'builtin' | 'verified_connector' | 'synthesized_l2' | 'synthesized_l3'
  sideEffect: 'pure_local' | 'external_read' | 'external_write' | 'vault_access'
  allowedEgress?: string[]
  credentialMode?: 'none' | 'brokered_lease'
  requiredProvenanceFields?: string[]
}

export interface ToolExecutionMeta {
  readonly instanceId: string
  readonly generation: number
  readonly runId: string
  readonly invocationId: string
  readonly blueprintId?: string
}
```

### 3.4 缝隙 4（`packages/core/session`）：基于 `session-projection` 的乐观锁权威状态命令缝隙

在 `session-projection` 之上暴露轻量的乐观锁命令提交缝隙，让模型轮次与 `client-ui-cordis` 临时面板共享同一份强一致 `TaskState`，避免维护两套分裂状态：

```ts
export interface StateCommand<TPatch = unknown> {
  readonly instanceId: string
  readonly commandId: string          // 幂等键
  readonly expectedRevision: number   // 乐观锁版本号
  readonly actor: 'user_panel' | 'agent_turn' | 'lifecycle_controller'
  readonly op: string
  readonly payload: TPatch
}

export interface StateCommitResult<TState = unknown> {
  readonly revision: number
  readonly snapshot?: TState
  readonly delta: JsonPatchOperation[] // RFC 6902（兼容 AG-UI STATE_DELTA）
}
```

---

## 四、Part B — 完整上层可插拔插件栈（`@deepseek-ai/dsh-personal-bundle`）

### 4.1 插件包清单与三角色解耦矩阵

以下 5 组插件全部遵循 DSH **三角色解耦模式（Definition / Provider / Consumer）**，且所有副作用通过 `ctx.effect()` 注册，支持干净热卸载：

| 所属平面 | 插件包名 | 三角色定位 | `inject` 依赖 | `provide` 服务 / 职责 | `ctx.effect` 可逆清理行为 |
|---|---|---|---|---|---|
| **控制平面** | `dsh-blueprint` | 定义 + 提供方 | `agents` | `ctx.blueprints`（`AgentBlueprintRegistry`） | 卸载时注销蓝图定义 |
| **控制平面** | `dsh-change-classifier` | 提供方 | `agents`、`blueprints`、`userApproval` | `ctx.changeClassifier`（8 类确定性路由） | 解除轮次拦截监听 |
| **控制平面** | `dsh-capability-contract` | 定义 + 提供方 | `tools`、`skills` | `ctx.contracts`（硬契约过滤与缺口诊断） | 恢复基础工具目录投影 |
| **控制平面** | `dsh-gap-synthesizer` | 消费方 | `contracts`、`dynamicCordisRunner`、`userApproval` | L0–L3 缺口补齐，对接 Creator Mode `node:vm`/沙箱 | 卸载临时生成的 L2/L3 插件 Fiber |
| **运行与回收** | `dsh-lease-pep` | 提供方 + 拦截器 | `agents`、`tools`、`scope`、`userApproval` | `ctx.leases`（CAS `generation` PEP + 托管凭据出站代理） | 吊销活跃 Lease 并移除工具拦截器 |
| **运行与回收** | `dsh-schedule-guard` | 拦截器 | `agents`、`leases`、`schedule` | 将 `dsh-schedule` 绑定 `(instanceId, generation)` 与墓碑检查 | 在 `agent/revoking` 阶段取消实例定时任务 |
| **运行与回收** | `dsh-teardown-finalizer` | 提供方 | `agents`、`leases`、`vault`、`userApproval` | `ctx.teardown`（五阶段 Finalizer 协调与墓碑账本） | 注销 `agent/*` 销毁瀑布监听 |
| **运行与回收** | `dsh-reconciler` | 后台服务 | `agents`、`teardown` | 周期性核验孤儿资源与 `CLEANUP_PENDING` 补偿回收 | 宿主退出时停止巡检定时器 |
| **个人数据平面** | `dsh-vault` | **抽象定义** | *（无）* | `ctx.vault` 抽象服务契约（`PersonalRecord` 与目录发现） | 纯抽象缝隙 |
| **个人数据平面** | `dsh-vault-sqlite` / `dsh-vault-pg` | **存储提供方** | `vault` | MVCC 快照读、乐观锁写、墓碑与审计持久化 | 关闭数据库连接池 |
| **个人数据平面** | `dsh-vault-abac` | **策略提供方** | `vault`、`leases`、`userApproval` | NIST ABAC 引擎、敏感单次原子消费、防聚合重识别 | 清空内存一次性凭证并摘除拦截器 |
| **个人数据平面** | `dsh-vault-compute-pushdown` | **可信本地服务** | `vault`、`vaultAbac` | 本地敏感谓词计算（如 `geo.distance_bucket`）并回传粗粒度信号 | 注销本地计算谓词 |
| **个人数据平面** | `dsh-tool-vault` | **模型消费方** | `tools`、`vault`、`vaultAbac` | 向模型暴露仅目录发现 `vault_list_catalog` 与受控 `vault_query` | 注销模型侧 Vault 工具 |
| **双表面同步** | `dsh-task-state` | 提供方 | `session`、`agents` | `ctx.taskState`（版本号状态 + AG-UI 快照/增量事件） | 解除投影订阅 |
| **双表面同步** | `dsh-ui-surface-a2ui` | 前端消费方 | `taskState`、`clientUiCordis` | 受控可信 React 组件目录 + 强制数据溯源徽章 | 在 `agent/disposed` 时卸载临时面板 |
| **信任与卸载 UI** | `dsh-trust-dashboard` | 前端消费方 | `agents`、`leases`、`schedule`、`teardown` | 用户信任控制中心（活跃分身、租约、定时承诺、紧急全停） | 卸载侧边栏与仪表盘视图 |
| **信任与卸载 UI** | `dsh-teardown-ritual` | 前端消费方 | `teardown`、`vault`、`userApproval` | 三桶卸载确认单交互 UI + 本地/外部残留对照回执 | 卸载确认抽屉/弹窗视图 |

### 4.2 通过 `cordis.patch.yml` 无侵入组合 Profile（零内核 Fork）

用户直接通过 Profile Patch 文件将 `@deepseek-ai/dsh-personal-bundle` 叠在 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` 之上：

```yaml
# ~/.dsh/profiles/personal/cordis.patch.yml
# 直接叠在 @deepseek-ai/dsh-base + @deepseek-ai/dsh-web-app 之上
plugins:
  # 1. 个人主权数据平面（三角色解耦）
  - id: personal-vault-seam
    name: '@deepseek-ai/dsh-vault'
  - id: personal-vault-store
    name: '@deepseek-ai/dsh-vault-sqlite'
    config:
      dbPath: '${DSH_HOME}/personal-vault.db'
      enableAuditTombstones: true
  - id: personal-vault-abac
    name: '@deepseek-ai/dsh-vault-abac'
    config:
      sensitiveGrantTtlSec: 60
      aggregationWindowSec: 300
      maxGeoQueriesPerWindow: 5
  - id: personal-vault-pushdown
    name: '@deepseek-ai/dsh-vault-compute-pushdown'
  - id: personal-vault-tools
    name: '@deepseek-ai/dsh-tool-vault'

  # 2. 运行隔离、Lease PEP 与核验回收
  - id: personal-lease-pep
    name: '@deepseek-ai/dsh-lease-pep'
    config:
      defaultEgressPolicy: deny
      revocationBroadcastSlaMs: 2000
      credentialBrokerMode: gateway_only
  - id: personal-schedule-guard
    name: '@deepseek-ai/dsh-schedule-guard'
  - id: personal-teardown-finalizer
    name: '@deepseek-ai/dsh-teardown-finalizer'
    config:
      drainTimeoutSec: 30
      requireThreeBucketRitual: true
  - id: personal-reconciler
    name: '@deepseek-ai/dsh-reconciler'
    config:
      reconcileIntervalSec: 60

  # 3. 控制平面与声明式能力契约
  - id: personal-blueprints
    name: '@deepseek-ai/dsh-blueprint'
  - id: personal-change-classifier
    name: '@deepseek-ai/dsh-change-classifier'
  - id: personal-capability-contracts
    name: '@deepseek-ai/dsh-capability-contract'
  - id: personal-gap-synthesizer
    name: '@deepseek-ai/dsh-gap-synthesizer'
    config:
      maxAutoTier: L2 # L3 可执行代码必须经沙箱测试 + 人工显式审批
      promotePrivateArtifactsToSharedCatalog: false

  # 4. 双表面状态同步与信任控制面 UI
  - id: personal-task-state
    name: '@deepseek-ai/dsh-task-state'
  - id: personal-ui-a2ui
    name: '@deepseek-ai/dsh-ui-surface-a2ui'
    config:
      enforceProvenanceBadges: true
  - id: personal-trust-dashboard
    name: '@deepseek-ai/dsh-trust-dashboard'
  - id: personal-teardown-ritual
    name: '@deepseek-ai/dsh-teardown-ritual'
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

#### 4.3.2 显式八路确定性变更分类器（`dsh-change-classifier`）

运行期用户的自然语言输入经显式路由分级处理，避免每次微调条件都把整个 Agent 推倒重来：

| 用户自然语言示例 | 变更分类 | 系统确定性路由动作 |
|---|---|---|
| “预算降到 4500 元” | `PARAM_UPDATE` | 更新 `TaskState` 硬约束（`revision + 1`），局部重算与面板增量刷新（不重建分身） |
| “按通勤时间从短到长排” | `CAPABILITY_REUSE` | 调用已挂载的排序能力重排 |
| “再帮我加上早高峰地铁通勤分析” | `CAPABILITY_CHANGE` | 返回控制平面解析新契约 → 增量权限预览 → 用户确认后进入 `RECONFIGURING`（`generation + 1`） |
| “以后每天早上 8 点帮我扫一次新房源” | `COMMITMENT_ADD` | 创建绑定 `(instanceId, generation)` 的 `dsh-schedule` 任务并在 Trust Dashboard 显著展示 |
| “顺便帮我整理一下这个月的报销” | `NEW_INSTANCE_FORK` | 不污染找房分身，直接从只读底座并行派生独立的 `报销 AgentInstance` |
| “别再读取我公司地址了” | `PERMISSION_REVOKE` | 立即 CAS `bumpGeneration()`，毫秒级吊销对应 Lease（P95 ≤ 2 秒） |
| “把看房面板关了吧” | `UI_DISMISS` | 仅卸载面板视图，保留实例与权威状态 |
| “找房结束了，清空这个 Agent” | `TEARDOWN_REQUEST` | 进入 `TEARDOWN_PREVIEW` 三桶卸载确认仪式 |

> **安全铁律**：变更分类可由 LLM 辅助识别，但凡涉及**权限扩大、对外写操作、新增定时承诺、销毁实例**四类动作，必须经过确定性规则校验与 `dsh-user-approval` 门禁。

#### 4.3.3 `CapabilityContract` 契约规范（覆盖 `dsh-mcp-client` 与 `dsh-skill`）

单靠函数名与 JSON Schema 无法区分“总价”与“月租”，也无法约束不可信 MCP Server 的出站行为。`dsh-capability-contract` 在协议层之上叠加带摘要签名的统一契约：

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
| **L2** | 生成受限纯计算表达式 / 声明式 A2UI 面板配置 | 自定义打分公式、对比表格视图规格 | 静态副作用白名单检查 + `cordis-host-runner`（`node:vm`）预检 + 预览确认 |
| **L3** | 生成全新可执行代码或私有文件适配器 | 针对用户导入私有 CSV 房源表的清洗脚本 | 独立容器沙箱 + 自动单元测试 + 人工显式审批；**严禁自动沉淀入公共能力库**（防止硬编码泄露个人数据） |

> **诚实边界**：L0–L3 均无法凭空变出未授权的商业平台数据（封闭房源库、专有 VR 引擎）。遇到外部数据孤岛时必须显式告知缺口，并提供透明降级选项（接入已授权 MCP、用户导入 CSV、仅保留外部 VR 跳转链接或缩小承诺范围）。

---

### 4.4 运行隔离、Lease PEP 与核验回收插件族

#### 4.4.1 带幂等回滚保障的动态派生事务（TypeScript）

```ts
export async function derivePersonalAgent(
  ctx: Context,
  userId: string,
  approvedPlan: ApprovedDerivationPlan,
): Promise<AgentHandle> {
  verifyPlanDigest(approvedPlan)
  await ctx.userApproval.verifyRecordedConsent(userId, approvedPlan.consentId)

  // 步骤 1：先持久化登记创建意图，防止中途进程崩溃留下无主孤儿资源
  const reservation = await ctx.teardown.reserveInstance({
    ownerId: userId,
    blueprintId: approvedPlan.blueprint.id,
    generation: 1,
  })

  try {
    // 步骤 2：分配独立沙箱临时卷与默认拒绝的出站网络边界
    const sandbox = await ctx.sandbox.provision({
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

    // 步骤 4：经由缝隙 1 从命名工厂派生独立 AgentHandle 与受限 dsh-scope
    const handle = await ctx.agents.create({
      factoryName: approvedPlan.factoryName ?? 'default',
      blueprintId: approvedPlan.blueprint.id,
      instanceId: reservation.instanceId,
      metadata: { leases: leases.map(l => l.id), sandboxId: sandbox.id },
    })

    // 步骤 5：绑定已核验能力契约并标记活跃
    await ctx.contracts.bindToScope(handle.scope, approvedPlan.capabilities, leases)
    await ctx.teardown.markActive(reservation.instanceId)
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
6. **凭据隔离**：长期 API Key / OAuth Token 仅托管在出站网关（`dsh-lease-pep`），绝不注入沙箱环境变量或磁盘；
7. **工具与事件监听隔离**：依托 `@deepseek-ai/dsh-scope`（`ctx.tools.restrict()` + 实例级事件路由）；
8. **定时承诺隔离**：所有 `dsh-schedule` 任务强绑定 `(instanceId, generation)`，触发前核验活体与墓碑；
9. **状态与面板隔离**：`dsh-task-state` 与 `client-ui-cordis` 直接拒绝指向暂停或已销毁实例的命令；
10. **费用与速率预算隔离**：单实例独立配置 Token/费用上限与单能力 RPM 限额。

#### 4.4.3 CAS `Lease + generation` 实时撤权与防 TOCTOU

`dsh-lease-pep` 挂载于 `dsh-tools` 的 `tool/before-execute` 瀑布流拦截点：
- 每次工具调用、Vault 访问、外部出站与 `dsh-schedule` 触发均携带缝隙 3 透传的 `(instanceId, generation)`；
- 撤权或进入销毁时，服务端以**同事务 CAS 原子提交**：推进 `generation = generation + 1`、置租约失效或写入销毁态；
- 任何携带旧 `generation` 的并发或迟到调用在 PEP 网关层直接故障关闭（fail-closed），目标阻断延迟 **P95 ≤ 2 秒**。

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
    PROVISIONING --> ACTIVE: 健康检查通过

    ACTIVE --> ACTIVE: PARAM_UPDATE (参数局部重算)
    ACTIVE --> RECONFIGURING: CAPABILITY_CHANGE (审批后 gen+1)
    RECONFIGURING --> ACTIVE
    ACTIVE --> PAUSED: 用户暂停
    PAUSED --> ACTIVE: 用户恢复

    ACTIVE --> TEARDOWN_PREVIEW: 请求许可销毁
    PAUSED --> TEARDOWN_PREVIEW: 请求许可销毁
    FAILED --> TEARDOWN_PREVIEW: 故障清理
    TEARDOWN_PREVIEW --> ACTIVE: 用户取消
    TEARDOWN_PREVIEW --> TEARDOWN_APPROVED: 完成三桶裁决
    TEARDOWN_APPROVED --> REVOKING: 冻结 + CAS gen+1 + 撤权
    REVOKING --> CLEANUP_PENDING: 进入 Finalizer 协调
    CLEANUP_PENDING --> DRAINING: 取消并排空在途任务
    DRAINING --> CLEANING: 控制器落盘桶 1/2 + 清临时资源
    CLEANING --> VERIFYING: 零残留 Finalizer 核验
    VERIFYING --> CLEANUP_PENDING: 发现残留 / 待重试
    VERIFYING --> DESTROYED: 全部通过 + 封存不可逆墓碑
```

> **防复活不变量**：若延迟 Webhook、异步 MCP 回调或迟到 `dsh-schedule` 触发器在 `DESTROYED` 之后抵达，缝隙 1 的 `AgentTombstoneGuard` 立即硬拒绝任何惰性拉起，并将迟到消息投入隔离死信审计队列，绝不允许已销毁的 `instanceId` 死而复生。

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

#### 4.5.3 Cordis `ctx.vault` 服务抽象契约（`@deepseek-ai/dsh-vault`）

```ts
// packages/personal/vault/src/index.ts（三角色抽象定义缝隙）
import { Service, type Context } from '@deepseek-ai/cordis'

export interface VaultCatalogEntry {
  category: string
  slot: string
  sensitivity: 'public' | 'ordinary' | 'restricted' | 'sensitive'
  schemaRef: string
  recordCount: number
  // 刻意不包含数据值（仅目录发现）
}

export interface VaultReadRequest {
  instanceId: string
  generation: number
  category: string
  slots?: string[]
  purpose: string
  /** 严格区分“仅本地推理读取”与“发往第三方接口”两项独立权限 */
  egressTarget: 'local_only' | { externalDomain: string }
  singleUseGrantId?: string
}

export interface ComputePushdownRequest {
  instanceId: string
  generation: number
  predicateId: 'geo.distance_bucket' | string
  sensitiveRef: { category: string; slot: string }
  candidateInputs: unknown[]
  singleUseGrantId: string
}

export abstract class VaultService extends Service {
  static readonly name = 'vault'
  abstract listCatalog(userId: string): Promise<VaultCatalogEntry[]>
  abstract readAuthorized(userId: string, req: VaultReadRequest): Promise<PersonalRecord[]>
  abstract evaluatePushdown<TResult>(userId: string, req: ComputePushdownRequest): Promise<TResult>
  abstract commitAtTeardown(
    controllerIdentity: LifecycleControllerToken,
    userId: string,
    adjudicated: AdjudicatedBucketWrite[],
  ): Promise<VaultCommitReceipt>
}
```

#### 4.5.4 并发写冲突策略、NIST ABAC、防聚合重识别与敏感计算下沉

1. **仅目录发现（Menu-Only Discovery）**：新派生分身无法直接扫库，`dsh-tool-vault` 仅允许读取 `listCatalog()`（类别 Schema 与敏感级别，无具体值），按需再发起授权申请。
2. **多分身并发写策略（写路径统一收口至数据平面）**：
   - **读取**：基于 MVCC 版本快照，保证单轮任务视图一致；
   - **可合并集合类数据**（如收藏夹、标签集）：允许集合级 CRDT 自动合并；
   - **标量类数据**（如预算上限、居住地址）：**禁止静默 LWW（Last-Writer-Wins）覆盖**，采用乐观锁（`expectedVersion`）保留完整版本历史，冲突时交由用户显式裁决；
   - **事实与敏感记录**：采用追加写入 + Tombstone 撤销（保留纠错与删除权），任何 `sensitive` 变更必须经用户显式确认。
3. **NIST SP 800-162 ABAC 五步严序裁决（`dsh-vault-abac`）**：
   - **① 身份与活体核验**：校验 `(userId, instanceId, generation)` 活跃且无墓碑；
   - **② 显式拒绝优先**：命中黑名单或撤销记录直接阻断；
   - **③ 单条与查询集合级敏感判定（防聚合重识别）**：同时监测跨字段组合与滑窗高频查询——例如多次“距某地精确距离查询”叠加可三角定位用户的公司或住宅坐标。命中聚合风险时强制升格为单次确认或限流拦截；
   - **④ 敏感单次授权原子消费**：经 `dsh-user-approval` 签发的凭证精确绑定 `(instanceId, recordId, fields, action, recipient, requestId, shortTtl)`，首次执行时原子核销、彻底防并发重放；且**“本地读取（`local_only`）”与“外发第三方（`externalDomain`）”拆分为两项独立权限**；
   - **⑤ 敏感计算下沉 + 粗粒度够用信号回传**：计算 12 套房源是否在公司 5 公里内时，由可信本地服务 `dsh-vault-compute-pushdown` 直接在数据平面内完成计算，**不把公司精确坐标喂入大模型上下文**；且为防精确米数（如 `1243.7m`）反推坐标，仅回传粗粒度够用信号（`{ within_5km: true, distance_bucket: "1-2km", commute_tier: "short" }`）。

---

### 4.6 双表面同步、信任控制面 Dashboard 与三桶卸载确认仪式

#### 4.6.1 权威 `TaskState` 与受控溯源面板

- **杜绝状态漂移（`dsh-task-state`）**：自然语言对话与临时交互面板均不维护各自独立的最终状态，统一向基于 `session-projection`（缝隙 4）的权威 `TaskState` 提交带 `commandId` + `expectedRevision` 的幂等命令；落盘后广播兼容 AG-UI 的 `STATE_SNAPSHOT` 与 RFC 6902 `STATE_DELTA` 事件。
- **受控声明式界面（`dsh-ui-surface-a2ui`）**：避免让模型随意吐裸 HTML/JS（避开 *Against Generative UI* 一致性崩坏陷阱），优先由预审可信 React 组件库（A2UI）或沙箱 `iframe` 双向 JSON-RPC（MCP Apps / SEP-1865）渲染。平台组件层**强制展示数据溯源徽章**（`source_name`、`collected_at`、`coverage_note`、分页完整性、`missing_fields`），外部 VR 仅保留可验证原始跳转/受控嵌入。

#### 4.6.2 信任控制面 Dashboard（`dsh-trust-dashboard`）

Dashboard 不是给开发者看的日志后台，而是用户敢把个人事务交给多个分身的**核心安全阀**，必须一眼答清四个问题：
1. **现在有谁活着？**——活跃分身进程表（找房分身 A、报销分身 B、当前状态与实时费用消耗）；
2. **它们实际拿了什么权、答应了什么事？**——当前生效授权类别、最近撤权回执、全部绑定的 `dsh-schedule` 定时承诺（如“明天 08:00 检索新房源”）；
3. **怎么立刻叫停？**——每个分身独立的“一键暂停 / 一键销毁”按钮，以及全局“紧急全停”；
4. **销毁后到底清干净没有？**——明确分区展示“平台受控本地零残留核验结果”与“外部不可逆/第三方残留诚实披露”。

#### 4.6.3 三桶卸载确认仪式与五阶段 Finalizer 清理

在 `TEARDOWN_PREVIEW` 阶段——这是整个生命周期里用户注意力自然在场、认知摩擦最低的回顾时刻——`dsh-teardown-ritual` 展示支持“桶级批量 + 逐条覆盖”的卸载预览单：

- **桶 1 · 用户明确事实**（12 套收藏房源、3 条看房笔记）：默认建议保留进 `ctx.vault`（含敏感字段仍须逐条确认）；
- **桶 2 · AI 推断偏好**（“推测你偏好安静南向小区”）：**默认不转正**，必须由用户勾选“接受转正为 `user_fact` / 拒绝丢弃 / 暂存待定”；
- **桶 3 · 临时运行缓存**（检索缓存、临时文件、会话缓冲、临时面板）：默认彻底清除，仅允许用户手动“提升”个别条目。

确认后，`dsh-teardown-finalizer` 驱动缝隙 2 严格按五阶段执行，并由类 Kubernetes Finalizer 的 `dsh-reconciler` 兜底最终一致性：
1. **`REVOKING`（冻结与撤权）**：CAS `bumpGeneration()`、拒绝新命令、撤销全部 Lease 与待批审批、停用全部绑定的 `dsh-schedule` 定时承诺；
2. **`DRAINING`（结算在途任务）**：向在途工具/MCP 请求传播取消信号，超时强杀沙箱，核对已提交外部操作状态；
3. **`CLEANING`（受控数据处置）**：由**生命周期控制器以独立受限身份**将用户裁决通过的桶 1/桶 2 写入 `ctx.vault`（已撤权的分身绝不重获读权），随后彻底清除临时卷、运行缓存与实例专属向量索引；
4. **释放运行资源**：关闭 `dsh-mcp-client` 连接、尽力吊销支持 API 撤权的第三方 OAuth/会话、销毁容器/microVM、卸载临时面板、级联解开 Cordis 作用域；
5. **`VERIFYING → DESTROYED`（零残留核验与落墓碑）**：全部已登记 Finalizer 逐项核验 `运行进程=0 / 有效Lease=0 / 定时任务=0 / 活动订阅=0 / 临时存储=0 / 兄弟分身影响=0`。全部通过后原子封存不可逆 **`DESTROYED` 墓碑**；若存在第三方未确认残留，诚实停留在 `CLEANUP_PENDING` 交由 `dsh-reconciler` 重试并向用户展示原因。

**三层销毁边界的诚实披露**：
1. *平台完全可控并保证清零*：本地 Fiber/进程、沙箱临时卷、会话缓存、`dsh-schedule` 任务、平台侧 Lease、实例索引；
2. *尽力撤销并反馈回执*：支持吊销 API 的第三方 OAuth Token / 远程会话；
3. *平台无法单方撤回的外部现实（绝不做虚假承诺）*：已发出的消息、已提交的外部单据、第三方平台按隐私条款保留的日志、外部大模型厂商按协议保留的推理副本。

---

## 五、Part C — 可行性评估、分阶段 PoC 路线与量化验收门禁

### 5.1 结合 DSH 现状的 A / B / C / D 分级可行性矩阵

| 技术环节 | 评级 | 在 DeepSeek Harness 中的落地判断 |
|---|---|---|
| 只读底座 + 多实例并行派生 + Cordis 作用域隔离 | **A** | 今日即可落地（`dsh-agent` + `dsh-scope` + 缝隙 1） |
| 基于 MCP/Skills 的能力发现 + `CapabilityContract` 契约层 | **A** | 今日即可落地（`dsh-mcp-client` + `dsh-skill` + 元数据插件） |
| 长期个人 Vault + MVCC + 墓碑与审计 | **A** | SQLite / PostgreSQL + pgvector 高度成熟 |
| 多实例隔离 + CAS `generation` Lease PEP | **A / B** | `dsh-tools` 拦截器 + Docker/microVM 沙箱，需严格联调防 TOCTOU |
| 确定性变更分类器 + 权威 `TaskState` 双表面同步 | **B** | 基于 `session-projection`（缝隙 4）+ `client-ui-cordis` 结构扎实 |
| 分级 ABAC + 敏感单次原子消费 + 防聚合重识别 + 计算下沉 | **B** | ABAC 与原子消费经 `dsh-user-approval` 清晰可做，聚合阈值需场景打磨 |
| 三桶卸载确认仪式 + 五阶段 Finalizer 零残留核验 | **B** | 缝隙 2 + `dsh-reconciler` 工程模式成熟扎实 |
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
| **Stage 0（外部无侵入 PoC）** | 在不改一行业务内核前提下，用 `cordis.patch.yml` 验证当前 `dsh` | 最小 `dsh-vault-sqlite`、`dsh-lease-pep`、`dsh-teardown-ritual` 与 `dsh-trust-dashboard` 原型，沉淀精准驱动缝隙 1–4 的真实摩擦证据 |
| **Stage A（最小双分身闭环）** | 同步验证 **H1 + H2 + H3 + 多实例隔离** | 受控数据下双实例并行（找房 + 报销）+ 完整 Trust Dashboard + 双向 `TaskState` 面板 + 真实五阶段销毁与墓碑核验 |
| **Stage B（真实外部世界接入）** | 验证外部不完美性、定时承诺与实时撤权 | 接入 1 个真实地图/地理 API + 1 个用户导入 CSV / 公开 MCP + 1 个绑定 `dsh-schedule` 任务，实测缺字段、限流、透明降级与 CAS 撤权 |
| **Stage C（L2/L3 受限生成）** | 验证基于 `cordis-host-runner` 的受限缺口补齐 | 严格限定 4 类生成：自定义打分规则、导入数据清洗、对比图表规格、已授权数据上的沙箱局部计算 |
| **Stage D（长期运行与混沌可靠）** | 验证多周定时运行、崩溃恢复与数据保鲜 | 故障注入下 `dsh-reconciler` 自动恢复、`review_after` 过期复核、外部残留状态可视化 |

### 5.3 量化工程验收门禁

| 验收指标 | 初始工程基线目标 |
|---|---|
| 需求解析准确率（硬约束 / 软偏好 / 能力需求） | ≥ 95% |
| 已知能力缺口诚实识别与披露率 | ≥ 95% |
| 测试集内跨实例越权读 / 提权 / 敏感单次授权重放次数 | **均为 0**（工程回归门禁，非形式化绝对证明） |
| 对话与临时面板最终 `TaskState` 一致性 | **100%** |
| 销毁后平台受控本地资源残留率 & 对并行兄弟分身影响率 | **残留 0 / 兄弟影响 0** |
| 用户点击撤权到 PEP 网关硬阻断生效延迟 | **P95 ≤ 2 秒** |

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
| 控制平面与 DI 内核 | TypeScript / `@deepseek-ai/cordis` + `packages/core/*` 缝隙 1–4 | 拆分为多宿主分布式控制平面 |
| 能力与技能标准 | `@deepseek-ai/dsh-mcp-client` + `@deepseek-ai/dsh-skill` + `dsh-capability-contract` | 对接官方 MCP Registry / OCI 签名契约包 |
| 双表面面板与状态 | `packages/client` + `client-ui-cordis` + React A2UI 可信组件库 + `session-projection`（AG-UI 增量） | 跨 Web / Desktop / Mobile 受控渲染器 |
| 个人主权数据层 | SQLite（`dsh-vault-sqlite`，零配置本地优先） | PostgreSQL + `pgvector` / Solid 风格导出 |
| 租约与凭据托管 | 进程内/网关 CAS 租约表（`generation`）+ OS Keychain / 加密托管存储 | HashiCorp Vault / OIDC DPoP |
| 沙箱隔离与调度 | `@deepseek-ai/dsh-sandbox-policy` + Docker（默认禁外网）+ `dsh-schedule-guard` | Firecracker microVM 提供方 + Temporal 持久化工作流 |

---

> **结语**：DeepSeek Harness 已经用 Cordis 证明了“一切皆插件”可以让 Agent 运行时变得前所未有的清晰、可观察、可组合。在微内核上仅补齐 4 个极简生命周期/策略缝隙，并叠加 `@deepseek-ai/dsh-personal-bundle` 插件族，就能把这份底层工程美感直接转化为面向普通人的下一代软件体验：**把软件能力像水电一样随用随接、用完核验清零拔掉；而个人数据永远归用户自己所有、每一项授权与承诺都清晰可见。**
