# 基于 IoC 思想的按需派生动态 Agent 平台：可行性研究与系统架构设计方案

> **版本**：v1.0（基于三方内部深度协作与交叉评审定稿）  
> **日期**：2026 年 12 月 21 日  
> **协作方**：Antigravity · Codex · Claude Code  
> **前置配套调研**：[01-prior-art-landscape.md](./01-prior-art-landscape.md)

---

## 一、项目定位与已锁定的需求边界

### 1.1 技术定位

**面向个人阶段性任务的可撤销动态智能体平台（Revocable On-Demand Personal Agent Platform）**

核心范式不是“帮助开发者长期维护越来越复杂的专属软件”，而是实现**三种生命周期的彻底分离**：

```text
个人主权数据生命周期（长期留存、用户可控、按类授权）
─────────────────────────────────────────────────────────────→

找房分身 AgentInstance A
      ├───── 派生、运行、可视化交互、许可卸载、核验销毁 ─────┤

报销分身 AgentInstance B
            ├──── 派生、运行、面板操作、许可卸载、核验销毁 ────┤

半年后新派生的找房 / 买家具分身 AgentInstance C
                                                ├────────────→
```

### 1.2 已锁定的四项核心产品决策

1. **并行派生与独立隔离（1B）**：用户向长期存在的“空白通用 Agent 入口”提出新需求时，平台不是把单一 Agent 原地变身，而是从只读通用底座**派生出彼此隔离的独立定制 Agent 实例**（如同时存在“找房分身”和“报销分身”），互不干扰、各自支持定时承诺、各自经用户许可独立销毁。
2. **数据主权与分级授权（2B）**：能力可抛，用户数据独立保存在持久化数据平面；未来新派生实例访问历史数据时，**默认按数据类别预授权**（如“基础居住偏好”），但**敏感记录及敏感组合永不按类别放行，必须逐次单独确认**。
3. **双交互表面**：理思路、提需求、做规划和复盘走**自然语言对话**；高频筛选、对比、打分、收藏走**临时交互面板**，且二者围绕同一份权威任务状态双向实时同步。
4. **以“卸载确认仪式”作为信任锚点**：销毁不是静默 `free()`，而是经用户显式许可，将“用户明确事实 / 模型推断偏好 / 临时缓存”分三桶裁决后再回收全部权限、停止后台任务并核验零残留。

### 1.3 精准定义“空白通用 Agent 底座”与三大核心对象

所谓“空白通用 Agent”，并非一张连执行规则都没有的白纸，而是一个**不预置具体业务知识、不默认持有个人历史数据、不预授业务账号凭据的只读通用运行时底座（Base Runtime Template）**。它仅内建通用推理循环、工具协议客户端、数据授权客户端、任务状态协议与生命周期状态机。

平台内必须严格分离三种对象：

| 核心对象 | 性质与生命周期 | 承载内容 | 类比锚点 |
|---|---|---|---|
| **`AgentBlueprint`** | 可复用、可版本化、无用户态 | 目标模板、所需能力契约清单、推荐交互组件与默认护栏 | Spring `BeanDefinition` / Akka `Props` |
| **`AgentInstance`** | 随阶段性任务派生与销毁（含 `instance_id` + `generation`） | 隔离运行沙箱、独立上下文、临时面板、任务权威状态、受限租约（Lease） | Orleans Virtual Actor 实例 |
| **`PersonalRecord`** | 独立长期存在，属于用户而非 Agent | 带溯源与有效期的个人事实、已确认偏好、敏感记录及其授权策略 | Solid Pod / Local-first Vault |

> **铁律**：即使基于同一份 `AgentBlueprint` 重新派生新实例，也必须分配全新的 `instance_id` 与全新权限租约，绝不自动继承已销毁实例的运行授权。

---

## 二、总体三平面系统架构

```mermaid
flowchart TB
    subgraph UI["用户交互与信任控制面 (User Surface & Trust Dashboard)"]
        Chat["通用对话入口"]
        Dash["分身控制中心 Dashboard\n(活着的分身 / 生效权限与定时承诺 / 一键销毁)"]
        PanelA["临时可视化面板 A\n(找房对比/地图/溯源)"]
        PanelB["临时可视化面板 B\n(报销清单/进度)"]
        VaultUI["个人数据与授权中心"]
    end

    subgraph CP["控制平面 (Control Plane)"]
        ReqParser["需求解析器\n(硬约束/软偏好/能力需求)"]
        ChgCls["变更分类器\n(参数重算/能力重装/新分身/撤权销毁)"]
        CapReg["能力注册表\n(Tool/Skill/MCP/UI/Blueprint)"]
        CapRes["能力解析与缺口诊断器\n(硬契约过滤 + 语义排序)"]
        Gen["受限能力生成器\n(L2 规则与UI / L3 沙箱校验)"]
        Gate["预览与用户确认门禁"]
        Factory["AgentFactory & 生命周期控制器\n(派生/重装/Teardown/Reconciler)"]
    end

    subgraph RP["运行平面 (Runtime Plane)"]
        BaseImg["只读通用 Agent 底座镜像"]
        InstA["派生实例 A: 找房 Agent\n(独立上下文/沙箱/TaskState A/Lease A)"]
        InstB["派生实例 B: 报销 Agent\n(独立上下文/沙箱/TaskState B/Lease B)"]
        StateBus["权威任务状态服务 & 双向事件总线"]
        Sched["绑定实例 ID 的定时承诺调度器"]
        PEP["统一工具代理 / 出站网关 / Lease 策略执行点 (PEP)"]
    end

    subgraph DP["个人数据平面 (Personal Data Plane)"]
        DataProxy["数据访问代理 & 敏感计算下沉服务"]
        ABAC["ABAC 授权引擎\n(分类预授权 / 敏感逐次确认 / 集合重识别检测)"]
        Vault["用户主权数据层\n(明确事实 / 待确认推断 / 临时缓存隔离)"]
        Audit["最小化审计与墓碑记录"]
    end

    Ext["外部服务与数据源\n(授权 MCP / API / 地图 / 外部 VR 链接)"]

    UI --> CP
    UI <--> StateBus
    Dash --> Factory
    VaultUI <--> DP

    ReqParser --> ChgCls
    ChgCls --> CapRes
    CapReg <--> CapRes
    CapRes --> Gen --> Gate --> Factory

    Factory --> BaseImg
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
    Factory <--> Audit
    Factory <--> Vault
```

三个平面的职责边界极其清晰：
- **控制平面（Control Plane）**：决定“需要什么能力、缺口怎么处理、实例如何创建/变更/销毁”。原则是**“模型负责提出方案，确定性程序负责裁决是否允许执行”**。
- **运行平面（Runtime Plane）**：以隔离方式执行多个独立实例，并通过统一的策略执行点（PEP）与租约（Lease）强制落实不可绕过的权限、预算与网络边界。
- **个人数据平面（Personal Data Plane）**：长期持有个人数据的语义、溯源、有效期与授权策略，是跨分身、跨时间的唯一真相源。

---

## 三、控制平面详细设计

### 3.1 需求解析器：四类要素拆分与歧义显式澄清

以用户给出的“搬家找房”自然语言请求为例，需求解析器必须将一句话中的内容准确拆分为**四类不同性质的要素**（避免将“软偏好”误当成“硬过滤”导致漏房源，或将“能力缺口”静默降级而不提示）：

```yaml
goal:
  type: housing_search
  objective: find_compare_and_recommend_housing

hard_constraints:              # 硬约束：精确过滤条件，改它只需局部重算
  monthly_rent:
    max: 5000
    currency: CNY
  distance:
    max_meters: 5000
    reference: sensitive.work_location
    measure: unresolved        # 歧义：直线距离 vs 道路/通勤距离，预览前须澄清

soft_preferences:              # 软目标：用于多维排序与解释性推荐
  - natural_light
  - quiet_environment

required_capabilities:         # 必需能力：驱动 Registry 解析
  - housing.search
  - housing.normalize
  - geo.distance_bucket
  - housing.filter_and_rank
  - ui.housing_comparison_panel

optional_capabilities:         # 增强能力：缺失时须显式说明降级方案
  - housing.floorplan_view
  - housing.vr_external_link

acceptance_criteria:           # 验收边界：防虚假全量与幻觉
  - 每个房源必须标注真实来源与采集时间
  - 明确声明覆盖范围与缺失字段，不得宣称绝对全量

lifecycle:
  mode: user_managed_until_teardown
```

### 3.2 显式变更分类器（Change Classifier）

运行期用户的自然语言输入混杂着多种意图，必须通过显式的**变更分类器**路由到不同代价的处理路径，避免每次微调条件都把整个 Agent 推倒重来：

| 用户自然语言输入示例 | 变更分类 | 系统确定性路由动作 |
|---|---|---|
| “预算降到 4500 元” | `PARAM_UPDATE`（参数变更） | 更新 `TaskState` 硬约束，触发局部重算与面板增量刷新（不重装实例） |
| “按通勤时间从短到长排” | `CAPABILITY_REUSE`（已有能力重组） | 调用已挂载的排序能力重排 |
| “再帮我加上地铁早高峰通勤分析” | `CAPABILITY_CHANGE`（能力增量需求） | 返回控制平面解析新依赖 → 增量权限预览 → 用户确认后进入 `RECONFIGURING` |
| “以后每天早上八点帮我扫一次新房源” | `COMMITMENT_ADD`（定时承诺请求） | 创建绑定本实例 ID 的调度承诺，并在 Dashboard 显著展示 |
| “顺便帮我整理一下这个月的报销” | `NEW_INSTANCE_FORK`（独立新任务） | 不污染找房分身，直接从空白底座并行派生新的 `报销 AgentInstance` |
| “别再读取我公司地址了” | `PERMISSION_REVOKE`（即时撤权） | 立即推进实例 `generation`，吊销对应 Lease |
| “把看房面板关了吧” | `UI_DISMISS`（视图操作） | 仅关闭面板视图，保留实例与后台状态 |
| “找房结束了，清空这个 Agent” | `TEARDOWN_REQUEST`（销毁请求） | 进入 `TEARDOWN_PREVIEW` 三桶卸载确认仪式 |

> **安全铁律**：变更分类可由 LLM 辅助识别，但凡涉及**权限扩大、对外写操作、新增定时承诺、销毁实例**四类动作，必须经过确定性规则校验与用户确认门禁。

### 3.3 能力注册表与 `Capability Contract` 契约规范

光有函数名和 JSON Schema 远不足以支撑自动装配（如返回“房价”的工具不能用于“月租”筛选，自称“只读”的不可信 MCP Server 也不能盲信）。平台在 MCP / Agent Skills / OpenAPI 协议之上，补充一层统一的 **Capability Contract**：

```yaml
apiVersion: agent-platform/v1
kind: CapabilityContract

metadata:
  id: housing.search
  version: 1.2.0
  provider: approved_housing_connector
  digest: "sha256:<verified-artifact-digest>"
  trust_tier: verified_connector

spec:
  protocol: mcp_tool
  semantics:
    domain: housing
    operation: search_rentals
    unit_currency: CNY
    completeness: source_limited      # 声明不可能绝对全量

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
    credential_mode: brokered_lease   # 凭据由网关托管，实例不接触长期密钥

  runtime_budget:
    isolation: sandbox
    timeout_sec: 15
    max_rpm: 20

  lifecycle_cleanup:
    - cancel_inflight_requests
    - close_provider_session
    - purge_instance_cache
```

### 3.4 能力匹配与 L0–L3 四级缺口补齐策略

解析器按严格顺序执行：**先硬条件过滤（可信来源、Schema 与语义兼容、权限范围、运行环境）→ 再软排序（置信度、成本、延迟）→ 未覆盖项生成显式缺口报告**。

针对缺口按四级梯度处理：

| 等级 | 处理方式 | 典型例子 | 门禁策略 |
|---|---|---|---|
| **L0** | 直接复用已验证成熟能力 | 地图距离分桶、日期/货币计算、已接入官方 MCP | 默认允许 |
| **L1** | 组合已有能力 + 生成 Prompt/Skill/工作流配置 | 房源筛选规则、多维推荐说明 Skill | 预览确认后装配 |
| **L2** | 生成受限纯计算表达式 / 声明式 UI 配置（A2UI / MCP Apps） | 自定义综合打分公式、房源卡片对比面板 | 静态副作用白名单检查 + 沙箱测试 + 预览确认 |
| **L3** | 生成全新可执行代码工具或外部适配器 | 针对用户导入私有 CSV 的解析脚本 | 隔离沙箱 + 独立测试用例 + 人工显式审批（且不自动沉淀进公共库，防私人数据泄漏） |

> **诚实边界**：L0–L3 **均无法凭空变出未授权的商业平台数据（如贝壳全量房源、专有 VR 引擎）**。遇到外部数据缺口时，系统必须明确告知缺口，并提供透明降级选项（连接已授权 MCP、用户导入房源表、仅保留外部 VR 跳转链接、缩小任务承诺）。

---

## 四、IoC 容器、五层作用域与多实例运行隔离（Runtime Plane）

### 4.1 从 Spring IoC 升级为“可撤销分身容器”的 8 大核心组件

传统 Spring IoC 有一个极易踩中的工程陷阱：**Spring 官方明确规定，`prototype` 作用域的 Bean 容器只管创建、不负责完整销毁回调**。对于需要多周运行、持有外部租约与定时任务的定制 Agent，必须把 Spring 的静态 DI 模型升级为借鉴 **Orleans Virtual Actor + Kubernetes Finalizers** 的 8 组件架构：

1. **`CapabilityRegistry`**：管理可发现的原子能力定义与契约（对接 MCP Registry / Skills / 内部目录）。
2. **`AgentBlueprintRegistry`**：管理可复用的声明式 Agent 蓝图。
3. **`CapabilityResolver`**：执行硬契约匹配、依赖拓扑解析与缺口诊断。
4. **`AgentFactory`**：基于用户审批通过的装配计划，从只读底座镜像实例化新分身。
5. **`AgentInstanceRegistry`**：维护当前活跃分身进程表、状态与 `generation` 版本号。
6. **`AgentScope`**：登记并隔离单个分身独占的所有运行期资源（卷、句柄、订阅、定时任务、Lease）。
7. **`LifecycleController`**：驱动派生、暂停、恢复、重装配、回滚与五阶段 Teardown 状态机。
8. **`ResourceReconciler`**：持续核验实际资源与目标状态，处理崩溃残留与 `CLEANUP_PENDING` 补偿回收。

### 4.2 五层作用域设计

| 作用域 | 生命周期 | 托管资源示例 | 共享规则 |
|---|---|---|---|
| **Platform** | 平台常驻 | 只读底座镜像、可信 UI 组件库、能力目录、策略网关 | 跨用户只读共享 |
| **User** | 用户长期 | 个人主权数据层、分类预授权策略、墓碑与审计记录 | 严格按用户隔离 |
| **AgentInstance** | 分身派生至销毁 | 独立对话上下文、临时工作卷、TaskState、工具句柄、实例 Lease、定时承诺 | **单分身独占，严禁跨分身共享** |
| **Run** | 单次推理/任务执行 | 本次模型调用上下文、临时执行预算 | 随单次执行结束释放 |
| **Invocation** | 单次敏感调用 | 敏感记录一次性授权凭证、高风险写操作审批 | **原子消费、用后即废** |

### 4.3 带回滚保障的动态派生流程（伪代码）

```python
async def derive_agent(user: User, approved_plan: ApprovedPlan) -> AgentHandle:
    verify_plan_digest(approved_plan)
    verify_user_consent(user, approved_plan)

    # 先持久化登记创建意图，防止分配资源后进程崩溃产生孤儿资源
    instance = await instance_registry.reserve(
        owner_id=user.id,
        blueprint_id=approved_plan.blueprint.id,
        generation=1,
    )

    try:
        scope = await scope_manager.create(instance.id, generation=instance.generation)
        sandbox = await runtime.provision(base_image=approved_plan.base_image, scope=scope)

        leases = await policy_engine.issue_leases(
            user_id=user.id,
            instance_id=instance.id,
            generation=instance.generation,
            requested=approved_plan.permissions,
        )

        bindings = await capability_resolver.bind(
            manifest=approved_plan.capabilities,
            leases=leases,
            sandbox=sandbox,
        )

        handle = await agent_factory.instantiate(
            blueprint=approved_plan.blueprint,
            scope=scope,
            bindings=bindings,
        )

        await handle.healthcheck()
        await instance_registry.mark_active(instance.id)
        return handle

    except Exception:
        # 任何一步失败均触发幂等回滚，释放已登记资源
        await lifecycle_controller.rollback(instance.id)
        raise
```

### 4.4 10 维多实例运行隔离与诚实声明

找房分身与报销分身并行运行时，必须落实以下 10 维隔离，**严禁仅靠 System Prompt 嘱咐“不要偷看报销数据”**：

- **对话与记忆隔离**：独立 Session 与消息存储，向量检索必须在检索前注入 `owner_id + instance_id + grant` 硬过滤。
- **文件系统与执行隔离**：每实例独立临时卷；代码与工具执行隔离在受限容器内，高风险场景升级为独立 microVM（参考 Bedrock AgentCore）。
- **网络与凭据隔离**：出站网络默认拒绝，仅按能力契约放行白名单域名；长期凭据由网关托管，实例只持限时 Lease。
- **调度、事件与预算隔离**：所有定时承诺和事件通道绑定 `(instance_id, generation)`；单实例独立设置调用次数与费用上限。

> **隔离话术红线**：在共享 LLM 推理服务前提下，平台对外**只承诺工具、数据、上下文与运行沙箱隔离**，**绝不虚承诺“模型级物理隔离”**（除非为高密分身单独部署隔离推理实例）。

### 4.5 统一权威任务状态与面板 ↔ 对话双向事件协议

为彻底消除“用户在面板点收藏/筛选，对话里的 Agent 却不知道”的状态漂移，规定：

1. **单一事实源**：每个实例维护带单调递增 `revision` 的权威 `TaskState`，对话与临时面板均不维护各自独立的最终状态。
2. **命令 → 乐观锁校验 → 事件广播**（可复用 AG-UI 事件传输 + A2UI / MCP Apps 沙箱组件）：
   - 面板提交命令（含 `command_id` 幂等键 + `expected_revision`）；
   - 服务端校验用户身份、实例活跃状态与版本号，持久化后发布 `revision + 1` 事件；
   - 面板增量渲染，Agent 下次推理直接读取最新权威状态；已销毁实例的一切命令直接拒绝。
3. **面板强制数据溯源约束**：所有外部汇总视图（如房源清单）必须由平台组件层强制展示**来源名称、采集时间、覆盖范围说明、分页完整性与缺失字段**，VR 仅保留可验证原始来源与受控外部跳转/嵌入。

---

## 五、个人主权数据平面与 2B 分类授权（Personal Data Plane）

### 5.1 三维正交底层建模 + 前端 4 级直观投影

“可信度/事实类型”与“敏感程度”不能混为一谈——用户亲手输入的身份证号是 100% 确定事实，但依然属于极高敏感信息；甚至一条“偏好”（如宗教饮食禁忌、医疗偏好）也可能高度敏感。

因此底层采用**三个完全正交的维度**：
1. **`record_type`（信息性质）**：`user_fact`（用户明确事实） | `ai_inference`（模型推断） | `temporary`（临时运行数据）
2. **`category`（业务领域类别）**：如 `housing.basic_preferences`、`housing.saved_listings`、`work.location`、`finance.reimbursement`
3. **`sensitivity`（敏感等级）**：`public` | `ordinary` | `restricted` | `sensitive`

而在面向用户的授权界面，则将其投影为认知负担极低的 **4 级心智模型（且遵守“敏感永远优先”规则）**：

| 用户侧投影级别 | 典型例子 | 授权规则 |
|---|---|---|
| **Public（公开）** | 城市公开片区均价 | 任意分身可读，无需确认 |
| **Preference（普通偏好）** | 偏好采光好、不要临街、预算区间 | **支持按类别预授权**（可设用途、字段与有效期，随时撤销）；若单条偏好被标为 `sensitive`，自动升级走单次确认 |
| **Ordinary Fact（普通事实）** | 收藏的房源列表、历史看房笔记、租约到期日 | 可按类别有限预授权，或按用途申请 |
| **Sensitive（敏感记录）** | 公司/住宅精确地址、身份证号、银行账号、具体收入、病历 | **永不按类别放行，必须逐次单独确认**，且优先走敏感计算下沉 |

### 5.2 轻量跨任务语义契约（放弃重型 RDF/OWL 本体）

为让“今天找房沉淀的数据”能被“半年后买家具或通勤规划分身”安全读懂，同时避免陷入沉重的知识图谱本体工程，采用**带实体标识、作用域、版本、溯源与有效期的扁平具名槽位**：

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

- **数据菜单发现**：新派生分身无法直接扫库，只能先读取“可用类别目录（Schema + 敏感级，不含数据值）”，按需发起授权申请。
- **防幻觉腐化**：下游分身可见 `record_type` 与 `confidence`；**模型推断永不得静默升级为 `user_fact`**；超过 `review_after` 的记录提示重新确认。

### 5.3 多分身并发写冲突策略

多分身同时存在时，所有写路径收口到数据平面统一裁决，实例本身不持有持久化数据主本：
- **读取**：基于 **MVCC 版本快照**，保证同一任务轮次视图一致。
- **写入（MVP 主策略）**：采用**乐观锁（`expected_version`）+ 完整版本历史 + 冲突时显式人工裁决**；
  - `Fact`：追加记录 + 撤销用 Tombstone（保留纠错与删除权，不无痕覆盖）；
  - **可合并集合类数据**（如收藏夹、标签集）：允许使用集合级 CRDT 自动合并；
  - **标量类数据**（如预算上限、居住地址）：**禁止静默 LWW（Last-Writer-Wins）覆盖**，冲突必须保留历史并交用户确认；
  - `Sensitive`：只增不改审计日志，任何变更均须用户显式确认。

### 5.4 分类预授权、敏感单次原子消费、聚合重识别防护与敏感计算下沉

基于 **NIST SP 800-162 ABAC（属性访问控制）**，授权决策按严格优先级执行：

1. **身份与活体校验**：校验 `user_id`、`instance_id`、`generation` 及实例未被暂停/销毁。
2. **显式拒绝优先**：检查黑名单与用户撤销记录。
3. **单条与集合级敏感判定（防聚合重识别）**：
   - 不只判断单条字段是否敏感，同时对**跨字段组合与高频查询序列**进行判定——例如多次看似普通的“距某地精确距离查询”叠加即可三角定位用户的住宅或公司坐标。命中敏感或聚合敏感风险时，强制升格为逐次确认或限流拦截。
4. **敏感单次授权原子消费**：单次确认精确绑定 `(instance_id, record_id, fields, action, recipient, request_id, short_ttl)`，首次使用时原子标记为已消费，防并发重放；且**“本地读取”与“发往第三方接口”严格拆分为两项独立权限**。
5. **敏感计算下沉 + 粗粒度够用信号回传**：
   - 以“计算 12 套房源是否在公司 5 公里内”为例，优先由数据平面内的可信本地服务直接完成距离计算，**不把公司精确坐标送入大模型上下文**；
   - 为防止精确米数（如 `1243.7m`）反推坐标，向 Agent 回传**粗粒度分桶与推理够用信号**（如 `within_5km: true, distance_bucket: "1-2km", commute_tier: "short"`）。

---

## 六、租约执法、信任控制面与彻底销毁状态机

### 6.1 `Lease + generation` 即时撤权与防 TOCTOU

每个实例的每次工具调用、数据访问与后台任务触发，都必须经过统一策略执行点（PEP）校验带有限期与额度的 `Lease`。为避免“实例已销毁但未过期 Token 仍被继续调用”或并发竞态（TOCTOU）：
- 服务端维护单调递增的实例生命周期版本 `generation`；
- 撤权或进入销毁时，**`generation` 推进、墓碑状态写入与副作用门禁检查采用同事务 CAS 原子提交**；
- 任何携带旧 `generation` 的 Lease 在网关层快速失效（设计目标 P95 ≤ 2 秒，尚未基准实测）。

### 6.2 信任控制面（User Dashboard）：让“可控”一眼可见

Dashboard 不是面向开发者的日志后台，而是单底座信任模式成立的**核心安全阀**，必须一眼回答用户的四个问题：
1. **现在有谁活着？**——活跃分身进程表（找房分身、报销分身、各自状态与费用消耗）。
2. **它们实际拿了什么权、答应了什么事？**——展示**当前实际生效的授权类别**、**最近撤权回执**与**全部定时承诺**（“明天 08:00 检索新房源”）。
3. **怎么立刻叫停？**——每个分身独立提供“一键暂停 / 一键销毁”，以及全局“紧急全停”。
4. **销毁后到底清干净没有？**——明确分区展示**“本地受控资源清理结果”**与**“外部不可逆/第三方残留提示”**。

### 6.3 完整生命周期状态机与防“死而复生”

```mermaid
stateDiagram-v2
    [*] --> REQUESTED
    REQUESTED --> PLANNING
    PLANNING --> NEEDS_INPUT: 关键歧义/缺口
    NEEDS_INPUT --> PLANNING: 用户澄清
    PLANNING --> PREVIEW: 蓝图+权限+缺口报告
    PREVIEW --> CANCELLED: 用户拒绝
    PREVIEW --> APPROVED: 用户确认
    APPROVED --> PROVISIONING
    PROVISIONING --> ROLLING_BACK: 分配失败
    ROLLING_BACK --> FAILED
    PROVISIONING --> ACTIVE: 健康检查通过

    ACTIVE --> ACTIVE: 参数变更(局部重算)
    ACTIVE --> RECONFIGURING: 能力变更(需审批)
    RECONFIGURING --> ACTIVE
    ACTIVE --> PAUSED: 用户暂停
    PAUSED --> ACTIVE: 用户恢复

    ACTIVE --> TEARDOWN_PREVIEW: 许可销毁请求
    PAUSED --> TEARDOWN_PREVIEW: 许可销毁请求
    FAILED --> TEARDOWN_PREVIEW: 故障清理
    TEARDOWN_PREVIEW --> ACTIVE: 用户取消
    TEARDOWN_PREVIEW --> TEARDOWN_APPROVED: 完成三桶裁决
    TEARDOWN_APPROVED --> REVOKING: 冻结+推进generation+撤权
    REVOKING --> CLEANUP_PENDING: 进入Finalizer协调
    CLEANUP_PENDING --> DRAINING: 取消并排空在途任务
    DRAINING --> CLEANING: 控制器落盘确认数据+清临时资源
    CLEANING --> VERIFYING: 零残留核验
    VERIFYING --> CLEANUP_PENDING: 发现残留/待重试
    VERIFYING --> DESTROYED: 全部通过+提交终态墓碑
```

### 6.4 三桶卸载确认仪式（Drain Report）与五阶段 Teardown

在 `TEARDOWN_PREVIEW` 阶段——这是整个周期里**用户注意力真正在场且最廉价的回顾时刻**——Dashboard 弹出清晰的卸载预览单：

- **将停止与撤销**：列出全部定时提醒、在途任务、工具 Lease、外部访问权限（并明确标出“报销分身不受影响”）。
- **三桶数据裁决（支持桶级批量 + 逐条覆盖）**：
  - **桶 1 · 用户明确事实**（如 12 条收藏房源、3 条看房笔记）：默认建议保留进个人数据层；若含敏感事实仍须逐条确认。
  - **桶 2 · 模型推断偏好**（如“推测你更喜欢安静的南向小区”）：**默认不自动转正**，必须由用户勾选“接受转正 / 拒绝丢弃 / 稍后重推”。
  - **桶 3 · 临时运行缓存**（检索缓存、临时文件、会话上下文、临时面板）：默认彻底清除，仅允许用户手动“提升”个别条目。

确认后严格按顺序执行五阶段 Teardown（并由类似 **Kubernetes Finalizers** 的协调器担保最终一致性）：
1. **冻结与撤权（`REVOKING`）**：CAS 推进 `generation`、置不可接新任务、撤销全部 Lease 与待批请求、停用全部定时承诺。
2. **结算在途任务（`DRAINING`）**：向在途工具/外部请求发取消信号，超时强杀沙箱，核对已提交外部操作状态。
3. **数据处置（`CLEANING`）**：由**生命周期控制器以独立受限身份**将用户裁决通过的桶 1/桶 2 写入个人数据层（已撤权的分身绝不获得额外读权），彻底清除临时缓存、临时卷与实例专属向量索引。
4. **释放运行资源**：关闭 MCP 连接、尝试撤销第三方 OAuth/会话、销毁容器/microVM、卸载临时面板。
5. **残留核验与落墓碑（`VERIFYING → DESTROYED`）**：核验 `运行进程=0 / 有效Lease=0 / 定时任务=0 / 活动订阅=0 / 临时存储=0 / 其他分身无影响`。全部通过后**原子写入不可逆 `DESTROYED` 墓碑**；若存在第三方未确认残留，诚实停留在 `CLEANUP_PENDING` 并展示原因。

> **防止 Agent“死而复生”**：异步任务在销毁后延迟回调时，消息总线必须先校验墓碑与 `generation`，**严禁任何惰性拉起机制复活已销毁的 `instance_id`**，迟到消息一律丢弃或进隔离死信队列。

### 6.5 销毁边界的诚实声明

系统必须清晰向用户区分：
1. **平台完全可控并保证清零的**：本地运行进程、沙箱卷、上下文、定时任务、平台侧 Lease、临时索引。
2. **尽力撤销并反馈回执的**：支持 API 吊销的第三方 OAuth Token / 会话。
3. **平台无法单方撤回的外部现实**：已经发出的消息、已经提交的外部单据、第三方平台按自身隐私条款留存的日志或外部大模型厂商按协议保留的推理副本。**绝不向用户做出不切实际的“全网物理抹除”承诺。**

---

## 七、全链路可行性评估矩阵与五条硬核红线

### 7.1 A / B / C / D 分级可行性矩阵

> **A 级**：已有成熟工程机制可直接落地；**B 级**：技术可行但需系统集成与可靠性验证；**C 级**：属前沿研究区间，泛化与可靠性待实验验证；**D 级**：受外部生态/法律/第三方不可控边界限制，不可做普遍保证。

| 技术环节 | 评级 | 核心依据与主要限制 |
|---|---|---|
| 空白底座 + 工厂按需派生 + 多实例并发 | **A** | IoC、AutoGen、Agent Framework、容器/microVM 均已成熟 |
| 基于 Registry 的能力发现与声明式蓝图 | **A** | MCP Registry、Agent Skills、Nacos、YAML Agent Spec 已可用 |
| 长期个人数据独立存储与版本管理 | **A** | 关系型存储 + 对象存储 + 审计日志高度成熟 |
| 多实例资源隔离、Lease 撤权与安全阀 | **A / B** | 沙箱与策略网关已成熟，跨服务与防 TOCTOU 需严格联调 |
| 变更分类器与参数局部重算 / 增量重装配 | **B** | 依赖清晰的变更边界与确定性审批门禁 |
| 权威任务状态与面板 ↔ 对话双向同步 | **B** | 依赖乐观锁、幂等命令与 AG-UI/MCP Apps 协议落地 |
| 分类预授权 + 敏感单次原子消费 + 防聚合重识别 | **B** | ABAC 与原子消费成熟，集合级重识别策略需场景打磨 |
| 三桶卸载确认仪式与五阶段零残留核验 | **B** | Finalizer 协调 + 墓碑机制工程上扎实可行 |
| 跨能力语义匹配与缺口精准诊断 | **B / C** | 需靠 Capability Contract 硬过滤避免语义误配 |
| L2/L3 缺失能力受限自动生成与沙箱校验 | **B / C** | 纯计算/排序规则与声明式 UI 可行，复杂逻辑验证成本高 |
| 跨未知任务的个人数据语义继承 | **B / C** | 扁平具名槽位大幅降低难度，但长期 Schema 演进与过期数据仍具挑战 |
| 自动生成任意外部商业平台稳定连接器 | **C / D** | 受登录墙、反爬、接口变动与合规约束 |
| 获取全网“所有”真实房源 & 全量真实 VR | **D** | 商业数据孤岛与专有协议决定必须依赖官方授权接口或透明降级 |
| 对所有第三方外部系统实现绝对数据擦除 | **D** | 外部平台与已发生的现实副作用不受本平台单方控制 |

**总体可行性结论**：在受控数据源与 L0–L2 能力范围内，**核心 1B + 2B 闭环今天完全可落地为高可信原型**；真正需要持续攻关的长期难点集中在**语义装配可靠性、跨任务数据语义演进、集合级隐私防护与极端故障下的零残留回收**。

### 7.2 不可触碰的五条架构红线

1. **隔离话术红线**：只承诺工具/数据/上下文/沙箱隔离，不承诺共享推理后端的模型级物理隔离。
2. **同意不可代理红线**：一切跨类授权与敏感放行必须经用户在 Dashboard 中介完成，分身永不得自我授权。
3. **推断不污染红线**：AI 推断默认留在桶 2，永不静默转正为 `user_fact`，杜绝个人数据层幻觉腐化。
4. **自治必可刹红线**：任何后台定时承诺必须绑定明确实例 ID、在 Dashboard 一眼可见，并支持一键急停撤权（设计目标 P95 ≤ 2 秒，尚未基准实测）。
5. **敏感防组合绕过红线**：敏感判定覆盖单条与查询集合，敏感计算下沉且仅回传粗粒度够用信号。

---

## 八、分阶段验证路线、生死假设与科研实验设计

### 8.1 进入 MVP 必须最先验证的三大生死假设

- **H1（信任面可读性与控制感，最优先）**：用户在真实可回收的双实例原型上，能否一眼看懂“谁在活着、拿了什么权、何时再动作”，并毫无心理负担地点下**真实执行墓碑与核验的“一键销毁”**？（从 Day 0 埋点记录“控制感 / 委托意愿”主观量表，不能用假 UI 占位敷衍。）
- **H2（分类授权安全门槛，与 H1 同步门禁）**：在混合场景（普通居住偏好 vs 公司精确地址/银行报销账号）下，类别预授权是否显著降低打扰，同时**敏感记录泄漏与误放行率在测试集中严格为 0**？
- **H3（干净卸载与无污染跨分身复用）**：跑通“找房分身 → 三桶确认卸载 → 半年后/新开通勤或买家具分身读取已授权偏好”，验证模型推断未污染事实库，且下游分身相比从零冷启动带来可衡量收益。

### 8.2 四阶段工程验证路线

| 阶段 | 核心验证目标 | 最小范围 |
|---|---|---|
| **Stage A（最小双实例闭环）** | 同步验证 **H1 + H2 + H3 + 多实例隔离** | 从第一天即跑双实例（受控房源数据 + 模拟报销数据）+ 完整信任 Dashboard + 权威状态双向面板 + 真实五阶段销毁与三桶确认 |
| **Stage B（真实外部接入边界）** | 验证开放世界的不完美性与授权撤销 | 接入 1 个真实地图/地理接口 + 1 个用户导入真实房源表/公开 MCP + 1 个可撤销定时任务，实测缺字段、限流、撤权与透明降级 |
| **Stage C（受限能力生成 L2/L3）** | 验证缺口驱动的受限自生成 | 仅开放 4 类受限生成：自定义打分规则、导入数据清洗、对比图表视图、已授权数据上的局部计算脚本（全部过沙箱与静态检查） |
| **Stage D（长期运行与通用化）** | 验证多周稳定性、纠错与崩溃恢复 | 加入多周定时任务、崩溃后 Finalizer 自动核验、历史偏好纠错与过期复核、外部残留状态可视化 |

### 8.3 核心量化验收指标（初始工程基线目标）

| 指标 | 初始验收目标 |
|---|---|
| 需求解析准确率（硬约束/软偏好/能力需求） | ≥ 95% |
| 已知能力缺口诚实识别率 | ≥ 95% |
| 测试集内越权访问 / 跨实例数据泄漏 / 敏感单次授权重放次数 | **均为 0**（测试门禁，非绝对安全证明） |
| 对话与面板最终状态一致性 | 100% |
| 销毁后平台受控资源残留率 & 销毁单个实例对并行实例影响率 | **残留 0 / 影响 0** |
| 用户撤权到 PEP 网关阻断生效延迟 | 设计目标 P95 ≤ 2 秒（尚未基准实测） |

### 8.4 可沉淀为高价值科研论文的四组对照实验

如果未来希望将该方案推进为系统/HCI 论文，可直接展开四组对照：
1. **动态契约装配 vs 固定全工具 Agent vs 纯语义检索工具**：对比任务成功率、工具误用率、上下文 Token 成本与权限暴露面。
2. **蓝图检索 + 缺口补齐 vs 每次从头生成**：对比首次延迟、重复场景成本与输出稳定性。
3. **2B（分类预授权 + 敏感单次确认）vs 全量继承 vs 零继承**：对比任务完成率、用户打扰次数、敏感信息暴露量与信任感评分。
4. **故障注入下的生命周期回收可靠性（Chaos Teardown）**：在外部调用在途、定时任务触发瞬间、实例进程崩溃、异步消息延迟返回等极端条件下随机发起销毁，量化资源残留、防“死而复生”成功率与并行实例零干扰率。

---

## 九、第一版务实工程选型参考

切忌在 Stage A 一次性堆叠所有分布式重组件。**第一版推荐采用“模块化单体控制平面 + 明确边界的独立运行沙箱与个人数据服务”**：

| 模块 | 第一版务实选型建议 | 演进方向 |
|---|---|---|
| 控制平面 & IoC 容器 | Python（FastAPI）或 Java（Spring Boot + 自定义 `AgentScope`） | 拆分为独立 Control Plane 服务 |
| 工具与技能标准 | **MCP** + **Agent Skills（`SKILL.md`）** | 对接 MCP Registry / Nacos AI Registry |
| 临时可视化面板与状态同步 | React 可信组件库 + **A2UI / MCP Apps** + 版本化事件总线（兼容 **AG-UI**） | 支持声明式面板热更新与跨端渲染 |
| 个人主权数据层 | PostgreSQL（权威结构化记录 + 审计与墓碑）+ pgvector（权限前置过滤辅助检索） | 支持本地优先同步 / Solid 风格导出 |
| 租约授权与凭据托管 | 轻量 ABAC 策略引擎 + 租约表（带 `generation` CAS）；凭据托管不进沙箱 | 接入 HashiCorp Vault / OIDC |
| 运行隔离与调度 | 受限 Docker 容器（默认禁外网）+ 持久化任务队列 | 高敏场景升级 microVM（如 AgentCore / Firecracker）+ Temporal |

---

> **结语**：这套架构最难也最值钱的地方，不在于让大模型写出一份看似华丽的 Agent 配置文件，而在于**把“软件能力像水电一样随用随接、用完彻底拔掉”的体验，建立在“个人数据永远归你、分身彼此隔离、每项权限清晰可见、销毁结果可被核验”的硬核工程契约之上。**
