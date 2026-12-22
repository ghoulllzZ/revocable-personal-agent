# 全网调研报告：与“IoC 空白 Agent + 工厂动态装配 + 用完即抛软件”相关的现有想法、产品、框架与论文

> **调研基准日期**：2026 年 12 月 21 日  
> **协作方**：Antigravity · Codex · Claude Code 三方联合检索、交叉核验与综合分析  
> **证据说明**：本文所有列举的框架、论文、协议与产品均经公开资料、官方文档、开源仓库或论文原文核实；对于社区误传但并不存在的 API 名称，文中亦明确辟谣；对未实际部署实测的项目，仅依据公开设计文档与已发布能力做定性比较。

---

## 一、核心研究结论

将你提出的构想拆解为底层问题，它由八个相互关联的技术命题构成：

1. 用自然语言定义并生成一个阶段性定制智能体；
2. 自动检索、发现并匹配已有的 Skill / Tool / MCP 等能力；
3. 将能力动态注入通用智能体运行底座（IoC 装配）；
4. 在能力缺失时，受限地自动生成新的工具、逻辑或交互配置；
5. 从同一个空白底座同时派生多个彼此隔离的定制实例并行运行（**1B**）；
6. 按需生成与任务匹配的交互式可视化面板，并与对话同步；
7. 在用户许可后完整撤权、卸载并彻底回收运行资源（防止“用完即留”）；
8. 个人数据独立于智能体生命周期长期留存，并按“类别预授权 + 敏感项逐次确认”供未来新实例复用（**2B**）。

### 核心调研发现

- **单点拼图已高度成熟**：上述八个子问题几乎每一个都已有成熟的工程实践、协议标准或前沿论文（尤其是 `AgentRegistry` / `AgentFactory` / `MCP` / `Agent Skills` / `MCP Apps` / `Disposable Software` / `Solid` / 沙箱微虚机隔离）。**切忌将“用工厂动态创建 Agent”本身当作核心创新点**——这一机制已有非常明确的工程先例。
- **真正仍有明显空位的组合**：在本次检索的公开证据范围内，**尚未发现**一款面向通用个人事务的落地产品完整打通以下四点闭环：
  1. **同质空白底座 → 并行派生多个互相隔离的分身 → 各自独立销毁**；
  2. **授权锚定在“个人数据层”而非“Agent 层”**（按数据类别预授权 + 敏感记录永不放行类别、逐次确认）；
  3. **“用完即抛”与“数据沉淀”之间存在显式交互仪式**（三桶卸载确认：明确事实 / AI 推断偏好 / 临时缓存），而非静默落盘或连带丢弃；
  4. **面向用户的信任控制面（Dashboard）**：一眼看清当前活着的几个分身、它们实际生效的权限与定时承诺、一键触发真实销毁与残留核验。

> 一句话定位：**别人都在做“Agent 的目录/工厂”，或者做“个人数据的 Vault”；几乎没有人认真打磨“用完即抛的动态分身”与“用户长期主权数据”之间那道衔接仪式与信任面。**

---

## 二、重点追查：你模糊记得的 `xxxRegister / xxxFactory` 到底是谁？

我们针对全球技术社区、主流云平台、开源框架与学术论文做了系统排查。一个诚实的判断是：**你记忆中的 `xxxRegister / xxxFactory` 很可能是多个真实存在的相似命名在大脑中发生了“概念合并”**。下面按**名称吻合度 + 机制重合度**给出完整候选清单，并附上“按你的技术背景对号入座”的速查指南。

### 2.1 高优先级候选总表

| 匹配度 | 项目 / 框架 / 论文 | 实际出现的名称 | 核心机制 | 与你构想的重合与差异 |
|---|---|---|---|---|
| **极高** | **DeepSeek Harness** | `AgentRegistry`、`AgentFactory`、`AgentHandle.dispose()`、`ctx.agents.setFactory()` | 注册表暴露创建入口，工厂提供装配逻辑，返回带生命周期控制的句柄；支持聊天创建插件/界面；`dispose()` 停止循环、注销实例并释放作用域资源 | **工程形态最接近**：注册表 + 工厂 + 作用域清理同时出现。但公开资料尚未覆盖“分类预授权个人主权数据层”与多实例 OS 级安全隔离 |
| **极高** | **Microsoft AutoGen Core** | `runtime.register_factory()`、`AgentType`、`AgentId` | **单个 API 同时包含 `register` 和 `factory` 两个关键词**。按 `(AgentType, AgentKey)` 标识实例，收到消息时按需由工厂懒创建实例 | 精准对应“注册工厂 → 按需派生多个隔离实例”。但官方生命周期文档标明实例换入换出尚未完整实现，且无个人数据分类授权与销毁确认仪式 |
| **极高** | **Microsoft Agent Framework** | `AgentFactory`、`ChatClientPromptAgentFactory`、`AddAIAgent(name, factory)`、`LocalAgentRegistry` | 微软将“AgentFactory”明确沉淀为架构模式：既支持从 YAML 声明式装配定制 Agent，也支持 DI 风格注册命名工厂与本地注册表 | 极其贴近“自然语言 → 声明式规格 → 工厂实例化”。但定位偏多 Agent 编排解耦，并非“用完即抛 + 个人数据解耦” |
| **极高** | **Spring Framework（IoC 原型）** | `BeanDefinitionRegistry`、`BeanFactory`、`ServiceRegistry`（及 Spring AI `ToolCallbackResolver`） | 经典 IoC 容器：`DefaultListableBeanFactory` 同时实现注册表与工厂；Eureka `InstanceRegistry` 提供“注册 → 租约续期 → 过期驱逐” | 如果你原本的直觉来自 Java/Spring，这就是最底层的概念母体。**关键陷阱**：Spring 的 `prototype` Bean 容器不负责销毁回调，动态 Agent 必须自建专属生命周期作用域 |
| **极高** | **Nacos AI Registry** | `Agent Registry`、`Skill Registry`、`MCP Registry`、`AgentSpecs Registry` | 国内生态主流注册中心，已同时涵盖远程 Agent、Skill、MCP 与可被本地工厂加载的声明式 `AgentSpecs` | 非常适合作为能力与蓝图发现层，明确区分“已部署远程 Agent”和“待实例化的 AgentSpec”。但不负责运行态隔离与个人数据治理 |
| **极高** | **Semantic Kernel** | `KernelPluginFactory` + 遗留 `RegisterSemanticFunction()` / `RegisterNativeFunction()` | 在**同一个框架**里同时出现 `Register*` 与 `*Factory`，最容易让人记忆串词 | 装配粒度停留在插件/函数，不是具备独立生命周期与数据边界的 Agent 分身 |
| **高** | **AgentFactory（学术项目，2026）** | `AgentFactory`（arXiv:2603.18000，PKU/PolyU/BAAI） | Meta-Agent 将成功解决过的任务固化为可执行 Python 子智能体 + `SKILL.md`，经执行反馈自我进化并可导出部署 | **理念正好互补**：它追求“把生成的可执行子 Agent 长期积累下来”，而你强调“能力用完即抛、个人数据长期保留”。二者结合需严防私人数据混入公共能力库 |
| **高** | **LLM Agents Factory（学术项目，2026）** | `LLM Agents Factory`（arXiv:2608.09934） | 基于结构化智能体画像库进行按需检索与领域 Agent 构建，降低每次从头生成的开销 | 对你平台“先检索成熟蓝图、缺口再生成”的混合路由很有参考价值 |
| **高** | **ToolRegistry / ToolFactory** | `Oaklight/ToolRegistry`（arXiv:2507.10593）、`ToolFactory`（arXiv:2501.16945 / `Simple-Efficient/Tool-Factory`） | `ToolRegistry` 统一管理 Python/OpenAPI/MCP 工具并跨模型适配；`ToolFactory` 自动读 REST API 文档生成并验证工具 | 分别覆盖你链路里的“统一工具目录”和“缺失工具自动生成”两环 |
| **高** | **GoLangGraph（社区项目）** | `AgentRegistry.RegisterFactory()`、`CreateAgentFromFactory(id, llmManager, toolRegistry)` | 公开 Go API 字面直接呈现“注册工厂 → 注入模型与工具注册表 → 创建 Agent” | 命名与你的描述几乎逐字吻合；属社区第三方项目（非官方 LangGraph），成熟度需单独评估 |
| **高** | **AutoAgent（HKUDS，2025）** | `register_agent()`、`register_tool()`（arXiv:2502.05957） | 零代码、纯自然语言创建与部署智能体，内部通过装饰器注册工具与智能体 | 覆盖“自然语言创建 Agent + 内部注册机制”，但未解决多分身运行隔离、临时面板双向同步与个人数据主权 |
| **中高** | **企业级 AgentRegistry 家族** | **Google Cloud Agent Registry**、**AWS Agent Registry（Bedrock AgentCore）**、**Solo.io `agentregistry`** | 集中登记、语义检索与治理组织内的 Agent、MCP Server、Skills、Prompts，配合 Gateway 做工具级白名单与 IAM 策略 | 解决企业级“能力目录与安全网关”，并非面向个人阶段性任务的动态分身销毁与三桶数据确认 |
| **中高** | **Official MCP Registry** | `MCP Registry`（`registry.modelcontextprotocol.io`） | Anthropic / GitHub / Microsoft 等共建的官方 MCP Server 元数据目录（`server.json`） | 标准化了工具服务发现层；本身只存 Server 元数据，不存具体工具调用质量与任务适用性 |
| **参考原型** | **Orleans `GrainFactory` / Akka `ActorRefFactory`** | `IGrainFactory.GetGrain<T>(key)`、`actorOf(Props)` | 分布式 Virtual Actor 模型：按需懒激活独立隔离实例，空闲超时自动 `OnDeactivateAsync` 回收，身份稳定而运行态短暂 | **与你 1B（并行派生独立分身、各自销毁）最同构的成熟系统模型**，只是原版面向通用计算而非 AI 能力与数据授权 |

### 2.2 避坑辟谣：几个容易被 AI 幻觉或社区误传的“伪名称”

- **Vercel AI SDK 的 `experimental_createToolRegistry`**：**并不存在**。社区常误记此名，实际上 Vercel 官方只有手写 `createRegistry()` 的教程模式和一个尚未落地的工具注册表设计提案（GitHub Issue #18021），另有第三方 npm 包提供了 `ToolRegistry`。
- **同名异义的 `AgentFactory` / `AgentRegister`**：
  - 早期学术界有 UCD Dublin 的经典 BDI 多智能体框架 **AgentFactory（AF/AF-APL，1998–2012）**，以及 PRICAI 2025 的自动化智能体系统设计框架 **AgentFactory（`da-factory`）**；
  - 区块链生态中有 **ClawNetwork `AgentRegister`** 和公共账本 **`agentregister.si`**，侧重链上身份登记与执行回执，与你的动态能力装配思路不同。

### 2.3 帮你快速对号入座：你当年最可能听过哪一个？

- 如果早期对话偏向 **Java / 后端架构 / Spring**：最可能是 **`BeanDefinitionRegistry` + `BeanFactory`**（或 **Nacos AI Registry** / **Spring AI**）。
- 如果早期对话偏向 **Python 多智能体框架**：最可能是 **AutoGen Core 的 `register_factory()`**、**`Oaklight/ToolRegistry`**、**`AutoAgent`（`register_agent`/`register_tool`）**，或 **2026 年的 `AgentFactory` 论文**。
- 如果早期对话偏向 **微软 / .NET / 企业 AI 栈**：最可能是 **Microsoft Agent Framework（`AgentFactory` + `LocalAgentRegistry`）** 与 **Semantic Kernel（`KernelPluginFactory` + `RegisterSemanticFunction`）** 串词。
- 如果早期对话偏向 **最新 AI 工程/开源 Harness 热点**：最可能是 **DeepSeek Harness（`AgentRegistry` + `AgentFactory` + `AgentHandle.dispose()`）**、**Google Cloud / AWS / Solo.io `AgentRegistry`** 或 **官方 `MCP Registry`**。

---

## 三、三条独立演进、正在你构想中交汇的技术脉络

跳出单个工具的名字，你的想法之所以让人兴奋，是因为它恰好站在 **2024–2026 年三条原本各自独立演进的前沿技术脉络的交汇点上**：

### 脉络 1：动态生成与自动化装配 Agent（Meta-Agent / Agent Factory / IoC Registry）

- **学术前沿**：
  - **AutoAgents**（IJCAI / arXiv:2309.17288）：按任务自动规划专家角色与协作团队；
  - **AIOS**（arXiv:2403.16971）：把调度、内存、工具和模型调用抽离为智能体操作系统内核；
  - **ADAS**（ICLR 2025 / arXiv:2408.08435）：通过 Meta Agent Search 在代码空间自动搜索并发明新智能体结构；
  - **AFlow**（ICLR 2025）：用 MCTS 在代码空间自动搜索优化 Agentic Workflow；
  - **MetaAgent**（ICML）：用有限状态机（FSM）动态编排多智能体与工具纠错；
  - **DynaSaur**（arXiv:2411.01747）、**ToolFactory**（arXiv:2501.16945）、**ToolMaker / LATM / CREATOR**、**SkillWeaver**、**SMITH**（arXiv:2512.11303）：超越预定义工具集，动态生成、验证并复用可执行工具/技能；
  - **AgentFactory**（arXiv:2603.18000）与 **LLM Agents Factory**（arXiv:2608.09934）：分别代表“可执行子智能体自进化沉淀”与“结构化蓝图按需检索装配”。
- **工程协议与生态**：**MCP**（工具协议）、**MCP Registry**（服务发现）、**Agent Skills**（`SKILL.md` 渐进式披露）、**A2A**（Agent2Agent Card 与发现）、**Oracle Open Agent Specification（Agent Spec）**、**Google ADK YAML Config**、**OpenAI Agents SDK**、**ChatGPT Workspace Agents**、**Google Opal**、**Manus**。
- **一句话判词**：这条赛道已经非常拥挤，但主流都在做**“静态目录 / 命名 Agent + 编排器”**或**“帮企业长期养一组固定 Agent”**，极少关注**个人阶段性事务的多分身隔离、显式卸载与个人数据归属**。

### 脉络 2：用完即抛 / 可塑软件 & 生成式 UI（Malleable & Disposable Software）

- **思想源头**：
  - **Ink & Switch《Malleable Software: Restoring User Agency in a World of Locked-Down Apps》**（Geoffrey Litt 等，2025）及 *Potluck / Embark / Patchwork* 系列实验：挑战封闭式 App 孤岛，主张软件应当像粘土一样可由最终用户低摩擦重塑；
  - **a16z《Disposable Software》**（Anish Acharya，2025-08-25）：当 AI 让软件生成成本趋近于零，大量原本因用户太少、周期太短而不值得开发维护的个人需求，都可以用“用完即抛的小软件”来满足。
- **技术落地与协议**：
  - **学术研究**：微软研究院 **DynaVis**（CHI 2024，动态合成可视化编辑控件）、**Jelly**（CHI 2025，意图 → 数据模型 → 动态 UI）、Google Research **Generative UI**（Gemini Dynamic View）；同时也已有反方反思（如 *Against Generative UI* 指出每次界面突变会破坏肌肉记忆与一致性）。
  - **开放协议**：**MCP Apps（SEP-1865）**（Anthropic/OpenAI 等联合推进，支持 `ui://` 资源与沙箱 iframe 双向 JSON-RPC 交互）、**A2UI**（声明式 UI 协议，模型输出结构、客户端用可信组件渲染）、**AG-UI**（Agent 与前端状态快照及增量事件协议）。
  - **产品形态**：v0、Lovable、Bolt、Replit Agent、Claude Artifacts、Gemini Generative Interfaces。
- **一句话判词**：这条脉络把“界面与微应用用完即抛”推到了实用边缘，但绝大多数产品停在“抛”本身——**几乎不回答：一次性微应用关闭后，用户沉淀下来的事实、收藏与偏好去哪了、未来谁能用、怎么防止数据孤岛再生？**

### 脉络 3：个人数据主权、运行隔离与安全边界

- **数据与软件解耦**：
  - **Solid Project**（Tim Berners-Lee / W3C）：Pod + WebID + Solid-OIDC/DPoP，核心理念正是“数据独立存在于个人 Pod 中，应用按授权挂载访问，卸载应用不带走数据”；
  - **Local-first Software**（Ink & Switch 2019，SQLite/CRDT）：用户本地持有完整数据控制权；
  - **Agent Memory**（Mem0、Letta/MemGPT）：解决 Agent 跨会话记忆，但设计重心往往偏向“让 Agent 越来越懂你”，而非“让用户精确掌控哪些数据能被哪个分身读”。
- **运行态隔离与安全研究**：
  - **Amazon Bedrock AgentCore Runtime**（按会话分配独立 microVM 隔离计算、内存与文件系统）与 **AgentCore Policy**（网关侧确定性策略执行）；
  - **Anthropic Managed Agents**（明确将“会话记录、控制循环、执行沙箱”三者解耦，警示凭据与不可信执行环境共置的风险）；
  - **阿里云百炼 Managed Agents**（托管沙箱 + 工具与会话解耦）；
  - **CaMeL**（arXiv:2503.18813，通过控制流与数据流分离及能力约束系统性防御 Prompt Injection）、**AgentSCOPE**（arXiv:2603.04902，评估 Agent 工作流中的上下文隐私泄漏）。
- **一句话判词**：基础设施已明确支持“**智能体对象、执行沙箱、任务状态、个人持久化数据四者拥有各自独立的生命周期**”，但在个人消费/效率端，尚未与“按需派生分身 + 三桶卸载仪式”完成产品级合体。

---

## 四、整体能力覆盖对比矩阵（定性公开证据）

> 符号说明：`●` 有明确公开实现或论文证据；`◐` 仅部分支持或停留在早期/局部机制；`—` 本轮公开资料未确认。  
> 本表基于截至 2026-12-21 的公开文档做定性对照，不构成统一基准实测评测。

| 代表方案 / 生态 | 自然语言按需创建 | 能力发现与注册 | 动态装配 | 多分身独立运行隔离 | 临时交互面板 | 显式卸载与资源核验 | 跨任务个人数据解耦 | 分类预授权 + 敏感单次确认 |
|---|---|---|---|---|---|---|---|---|
| **DeepSeek Harness** | ◐ | ● | ● | ◐ | ◐ | ● | ◐ | — |
| **AutoGen Core / AutoBuild** | ● | ◐ | ● | ◐ | — | ◐ | ◐ | — |
| **Microsoft Agent Framework** | ◐ | ◐ | ● | ◐ | — | ◐ | ◐ | ◐ |
| **Nacos AI Registry** | — | ● | ◐ | — | — | ◐ | — | — |
| **Google / AWS / Solo AgentRegistry** | — | ● | ◐ | ◐ | — | ◐ | — | ◐ |
| **AgentFactory（arXiv:2603.18000）** | ◐ | ● | ● | — | — | — | ◐ | — |
| **AutoAgent（HKUDS）** | ● | ◐ | ● | — | — | — | ◐ | — |
| **AgentCore Runtime + Policy** | ◐ | ● | ◐ | ● | — | ● | ◐ | ◐ |
| **ChatGPT Workspace Agents** | ● | ◐ | ● | ◐ | ◐ | ◐ | ◐ | ◐ |
| **Google Opal / Gemini GenUI** | ● | ◐ | ● | — | ● | — | ◐ | — |
| **Claude Code（Skills + MCP + Subagents）** | ◐ | ◐ | ● | ◐ | — | ◐ | ◐ | ◐ |
| **MCP Apps + A2UI + AG-UI** | — | — | ◐ | ◐ | ● | ◐ | — | — |
| **Solid / Local-first PDV** | — | — | — | — | — | — | ● | ◐ |
| **本项目设计目标（1B + 2B）** | **●** | **●** | **●** | **●** | **●** | **●** | **●** | **●** |

---

## 五、差异化定位：哪些直接复用，哪些才是真机会？

### 1. 已经被做透、应当直接复用的部分（勿重复造轮子）

- 工具标准化发现与调用协议（**MCP / MCP Registry**）
- 技能打包与渐进式加载格式（**Agent Skills / `SKILL.md`**）
- 对话内嵌沙箱可视化面板与双向事件传输（**MCP Apps / A2UI / AG-UI**）
- 基础的声明式 Agent 实例化工厂与单会话沙箱容器/microVM
- 租约（Lease）与凭据托管模式（**HashiCorp Vault / OIDC / ABAC**）

### 2. 依然具有真实研究价值与差异化的组合空位

1. **面向阶段性任务的能力契约匹配、缺口诊断与变更分类路由**（改预算做局部重算，加新能力才触发重装配，缺外部数据时诚实降级而非硬编）；
2. **多隔离分身的完整可撤销生命周期引擎**（派生、并发隔离、防止异步消息导致的“死而复生”、用户可见的残留核验）；
3. **对话与临时面板共享权威状态协议**（解决面板交互与对话上下文漂移，并强制数据溯源与覆盖范围标注）；
4. **“用完即抛”与“数据主权”的显式衔接仪式（三桶卸载确认）+ 分类预授权 / 敏感防聚合重识别保护**；
5. **以用户控制感为核心的信任控制面（Dashboard）**（让普通人一眼看懂当前活着的几个分身、实际生效权限与定时承诺，敢于委托、也能零心理负担一键销毁）。

---

## 六、精选精读论文与核心参考链接

### 建议优先精读的 5 组核心论文

1. **需求转智能体定义**：[AutoAgents (arXiv:2309.17288)](https://arxiv.org/abs/2309.17288) · [ADAS (arXiv:2408.08435)](https://arxiv.org/abs/2408.08435) · [AutoAgent (arXiv:2502.05957)](https://arxiv.org/abs/2502.05957)
2. **检索复用 vs 动态生成**：[AgentFactory (arXiv:2603.18000)](https://arxiv.org/abs/2603.18000) · [LLM Agents Factory (arXiv:2608.09934)](https://arxiv.org/abs/2608.09934) · [Evolution of AI Agent Registry Solutions (arXiv:2508.03095)](https://arxiv.org/abs/2508.03095)
3. **动态工具管理与生成**：[ToolRegistry (arXiv:2507.10593)](https://arxiv.org/abs/2507.10593) · [ToolFactory (arXiv:2501.16945)](https://arxiv.org/abs/2501.16945) · [DynaSaur (arXiv:2411.01747)](https://arxiv.org/abs/2411.01747) · [SMITH (arXiv:2512.11303)](https://arxiv.org/abs/2512.11303)
4. **多实例运行时与安全边界**：[AIOS (arXiv:2403.16971)](https://arxiv.org/abs/2403.16971) · [CaMeL: Defeating Prompt Injections by Design (arXiv:2503.18813)](https://arxiv.org/abs/2503.18813) · [AgentSCOPE Privacy (arXiv:2603.04902)](https://arxiv.org/abs/2603.04902)
5. **用完即抛软件与动态交互界面**：[a16z · Disposable Software](https://a16z.com/disposable-software/) · [Ink & Switch · Local-first Software](https://www.inkandswitch.com/local-first/) · [Microsoft Research · DynaVis (CHI 2024)](https://www.microsoft.com/en-us/research/publication/dynavis-dynamically-synthesized-ui-widgets-for-visualization-editing/) · [Google Research · Generative UI](https://research.google/blog/generative-ui-a-rich-custom-visual-interactive-user-experience-for-any-prompt/)

### 核心工程项目与协议官方入口

- **Registry & Factory 线索**：[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（[核心子系统设计](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/core.zh.md)） · [AutoGen Core Lifecycle](https://microsoft.github.io/autogen/stable/user-guide/core-user-guide/core-concepts/agent-identity-and-lifecycle.html) · [Microsoft Agent Framework Declarative Agents](https://learn.microsoft.com/en-us/agent-framework/agents/declarative) · [Nacos AI Registry](https://nacos.io/en/docs/latest/manual/user/ai/ai-registry-overview/) · [Google Cloud Agent Registry](https://docs.cloud.google.com/agent-registry/overview) · [AWS Agent Registry](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry.html) · [Solo.io agentregistry](https://github.com/agentregistry-dev/agentregistry) · [Oaklight/ToolRegistry](https://github.com/Oaklight/ToolRegistry) · [zzatpku/AgentFactory](https://github.com/zzatpku/AgentFactory) · [GoLangGraph API](https://pkg.go.dev/github.com/piotrlaczkowski/GoLangGraph/pkg/agent) · [Spring BeanDefinitionRegistry](https://docs.spring.io/spring-framework/docs/current/javadoc-api/org/springframework/beans/factory/support/BeanDefinitionRegistry.html) · [Orleans Grain Lifecycle](https://learn.microsoft.com/en-us/dotnet/orleans/grains/grain-lifecycle)
- **开放标准与运行时参考**：[Official MCP Registry](https://modelcontextprotocol.io/registry/about) · [MCP Tools Spec](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) · [Agent Skills Spec](https://agentskills.io/specification) · [A2A Protocol Discovery](https://a2a-protocol.org/latest/topics/agent-discovery/) · [A2UI](https://a2ui.org/) · [AG-UI Events](https://docs.ag-ui.com/concepts/events) · [Oracle Agent Spec](https://oracle.github.io/agent-spec/26.3.1/api/adapters.html) · [Solid Project](https://solidproject.org/faq) · [Anthropic Managed Agents](https://www.anthropic.com/research/managed-agents) · [Amazon Bedrock AgentCore Runtime](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-sessions.html) · [AgentCore Policy](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy.html) · [HashiCorp Vault Lease](https://developer.hashicorp.com/vault/docs/concepts/lease) · [Kubernetes Finalizers](https://kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/) · [NIST SP 800-162 ABAC](https://csrc.nist.gov/files/pubs/sp/800/162/upd1/final/docs/nist.sp.800-162-20190225.pdf)
