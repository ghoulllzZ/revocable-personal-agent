# [RFC / 架构提案] 基于 DeepSeek Harness 的可撤销按需个人 Agent 体系：极简内核缝隙 + `dsh-personal-bundle` 插件栈

> **预计阅读时间**：约 3 分钟  
> **配套详细技术方案（RFC）**：[02-rfc-architecture-zh.md](./02-rfc-architecture-zh.md)  
> **英文投递版（可直接发 GitHub Discussions）**：[01-pitch-en.md](./01-pitch-en.md)  
> **面向读者**：`deepseek-ai/deepseek-harness` 维护者与 Cordis 插件生态开发者

---

## 一句话摘要（TL;DR）

**DeepSeek Harness（`dsh`）** 已经给出了当前开源界最契合“**一切皆插件**”思想的 Agent 运行时底座：Cordis 时空可组合微内核、可逆副作用自动回收（`ctx.effect`）、`AgentRegistry` + `AgentHandle.dispose()`、`dsh-scope` 实例级隔离、`dsh-user-approval`、`dsh-mcp-client`、`dsh-skill`、`dsh-schedule`，以及可对话热加载插件与界面的 Creator Mode（`cordis-host-runner` / `client-ui-cordis`）。

本提案探讨如何在**完全不违背 DSH“无特权核心 / 极简微内核”哲学**的前提下，将其能力从“开发者编码会话运行时”自然演进到下一代个人范式——**可撤销按需个人智能体平台**（能力随任务用完即抛、个人数据独立长期留存、权限与销毁全程可核验）：

1. **在 `packages/core/*` 仅补齐 4 个极简、通用、100% 向后兼容的底层缝隙（Seams）**（对编码与企业场景同样受益）；
2. **严格遵循 DSH“三角色解耦模式”（定义 → 提供方 → 消费方）**，将整套上层能力设计为一组可插拔的 Cordis 插件族，通过 `cordis.yml` / `cordis.patch.yml` 组装为可选 Profile **`@deepseek-ai/dsh-personal-bundle`**，直接叠在 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` 之上。

---

## 一、核心痛点：三条本应彻底分离的生命周期被拧死在了一起

今天绝大多数个人 Agent 与“长期记忆”方案，都把三条性质完全不同的生命周期强行绑在同一个持久化会话里：

```text
个人主权数据生命周期（以年计 · 归属于用户 · 按类别预授权）
───────────────────────────────────────────────────────────────────────────────►

  找房分身 AgentInstance A（运行 2 周）
        ├──── 派生 · 运行 · 临时对比面板 · 三桶卸载确认 · 写入墓碑 ────┤

  报销分身 AgentInstance B（运行 3 天，与 A 完全并行隔离）
              ├──── 派生 · 运行 · 独立租约 · 核验零残留销毁 ────┤

  半年后的买家具 / 通勤规划分身 AgentInstance C
                                                      ├───────────────────────►
                                                      └─ 仅按类别读取用户已授权的
                                                         历史居住偏好，不继承旧实例权限
```

- **用完即抛软件（Disposable Software）** 证明了 AI 可以按需瞬间捏出一次性工具与界面，但它**只讲了“抛”，没讲数据怎么安全地“留”**；
- **通用 Agent 记忆框架** 致力于让单一 Agent “记住你的一切”，却容易把模型幻觉静默沉淀成长期事实，也无法防止跨任务隐私串味；
- **真正空缺的工程闭环**在于：**“用完即抛的多实例隔离分身”** 与 **“用户长期主权数据层”** 之间那套可验证的授权契约、**三桶卸载确认仪式**与**信任控制面（Dashboard）**。

**为什么 DeepSeek Harness 是最理想的落点？** 因为 Cordis 已经把“运行时副作用可逆（`ctx.effect` / `AgentHandle.dispose()`）”做成了微内核第一公民。把这种可逆性从**进程内插件卸载**延伸到**跨分身 Lease 吊销、异步资源核验清理与用户裁决式数据沉淀**，是顺势而为的架构进化，而不是生硬外挂。

---

## 二、DSH 已经做扎实的底座 vs. 仍缺失的 4 块关键拼图

| 架构维度 | DeepSeek Harness 现有已具备能力 | 迈向“可撤销个人 Agent 平台”的关键缺口 |
|---|---|---|
| **运行时与多实例生命周期** | Cordis DI 微内核、`AgentRegistry`（`create`/`resume`）、`AgentHandle.dispose()`、`dsh-subagent`（`spawn`/`fork`） | `setFactory()` 当前为单次注册槽位（社区已有 Discussion `#7245` 讨论）；缺少**多蓝图并行派生**、单调递增的 **`generation` + CAS 即时撤权**，以及阻止延迟异步/定时回调让旧实例“死而复生”的**不可逆墓碑（Tombstone）** |
| **能力契约、隔离与变更路由** | `dsh-tools` 瀑布拦截器、`dsh-scope`（`ctx.tools.restrict`）、`dsh-mcp-client`、`dsh-skill`、`dsh-sandbox-policy`、`dsh-user-approval` | 缺少覆盖 MCP/Skills 的声明式 **`CapabilityContract`**（强制数据溯源字段、出站域名白名单、`brokered_lease` 让长期凭据永不进沙箱）、**L0–L3 缺口补齐门禁**，以及区分“改参数局部重算”与“增能力重装配”的**确定性变更分类器** |
| **长期个人主权数据平面** | 只追加 `dsh-session` 会话日志、`session-projection`、动态上下文/记忆注入 | 缺少**独立于会话生命周期的个人主权 Vault**：`record_type × category × sensitivity` 三维正交建模、**分类预授权 + 敏感单次原子消费**、**防聚合重识别检测**，以及**敏感计算下沉**（在本地数据服务算完 `within_5km: true` 再回传，不把公司精确坐标喂给大模型） |
| **双交互同步、信任面与卸载仪式** | Creator Mode（`cordis-host-runner` / `cordis-client-runner` / `client-ui-cordis`）、`dsh-schedule`、确定性 `dispose()` | 缺少**带乐观锁版本号的权威 `TaskState`** 保证对话与临时面板 100% 同步；缺少一眼看清“谁活着 / 拿了什么权 / 有哪些定时承诺 / 一键叫停”的**信任 Dashboard**；缺少销毁前区分“用户事实 / AI 推断 / 临时缓存”的**三桶卸载确认仪式** |

---

## 三、一图看懂总体映射架构（极简内核缝隙 + 分层插件树）

不改动 DSH 的微内核本质，所有能力严格落入 DSH 现有的分层组合体系：

```mermaid
flowchart TB
    subgraph Surface["用户交互与信任控制面 (Browser / client-ui-cordis)"]
        Chat["统一自然语言入口"]
        Dash["信任控制中心 Dashboard 插件\n(活跃分身 / 生效 Lease 与定时承诺 / 一键销毁)"]
        Panel["受控声明式临时面板\n(A2UI / MCP Apps + 强制数据溯源徽章)"]
        Ritual["三桶卸载确认仪式 UI\n(明确事实 / AI 推断 / 临时缓存)"]
    end

    subgraph Bundle["可选上层 Profile：@deepseek-ai/dsh-personal-bundle（外部可插拔插件族）"]
        CP["控制平面插件族\n(dsh-blueprint · dsh-change-classifier · dsh-capability-contract · dsh-gap-synthesizer)"]
        RT["隔离、租约与核验回收插件族\n(dsh-lease-pep · dsh-teardown-finalizer · dsh-reconciler · dsh-schedule-guard)"]
        SYNC["双端状态同步插件\n(基于 session-projection 的 dsh-task-state)"]
        DP["个人主权数据平面插件族\n(dsh-vault · dsh-vault-abac · dsh-vault-compute-pushdown)"]
    end

    subgraph Seams["建议在 packages/core/* 补齐的 4 个极简非破坏性缝隙"]
        S1["缝隙 1 · dsh-agent：\n命名/多工厂槽位 + generation 版本号 + 墓碑拦截"]
        S2["缝隙 2 · dsh-agent：\ndispose() 可选多阶段 Finalizer 瀑布钩子"]
        S3["缝隙 3 · dsh-tools & dsh-scope：\n工具执行上下文透传 (instanceId, generation) 与契约元数据"]
        S4["缝隙 4 · dsh-session：\n基于 session-projection 的乐观锁权威状态命令缝隙"]
    end

    subgraph Base["DeepSeek Harness 现有底座 (@deepseek-ai/dsh-base + @deepseek-ai/cordis)"]
        Cordis["Cordis 微内核（DI · Context · 可逆 ctx.effect）"]
        Core["dsh-agent · dsh-scope · dsh-tools · dsh-session · dsh-user-approval"]
        Eco["dsh-mcp-client · dsh-skill · dsh-sandbox-policy · dsh-schedule · extensions/*"]
    end

    Surface <--> Bundle
    Bundle --> Seams
    Seams --> Base
```

---

## 四、一个 30 秒看懂的场景走查：双分身并行 + 三桶卸载

假设用户说：*“帮我找公司 5 公里内、月租 5000 以下、采光好又安静的房子；顺便帮我整理一下这个月的报销。”*

1. **并行隔离派生**：确定性**变更分类器**识别出两个独立任务，从只读底座并行派生出 **找房分身 A**（`inst-housing-001, gen=1`）和 **报销分身 B**（`inst-expense-002, gen=1`）。各自拥有独立的 `dsh-scope`、工具 Lease、临时面板和费用预算，互不可见。
2. **分级数据主权授权 + 敏感计算下沉**：
   - 分身 A 读取普通类别 `housing.basic_preferences` 走**分类预授权**（低打扰）；
   - 计算“距公司 5 公里内”触及 `sensitive.work_location`：通过 `dsh-user-approval` 触发**敏感单次原子确认**，且把距离计算**下沉到本地 Vault 服务**，仅向分身回传粗粒度信号（`within_5km: true, distance_bucket: "1-2km"`），不把精确坐标送进大模型上下文，同时对高频查询集合做防三角定位限流。
3. **双表面同步（权威 `TaskState`）**：用户在临时面板里点收藏/筛选（受控组件强制展示来源、采集时间与缺失字段），在聊天里说*“预算降到 4500”*。两边通过带乐观锁 `revision` + `commandId` 的命令修改同一份权威状态，局部重算、无需重建分身。
4. **三桶卸载确认仪式 + 核验零残留**：
   两周后用户租房完毕，在 **Trust Dashboard** 点击销毁找房分身 A。系统不静默 `dispose()`，而是弹出清晰的三桶确认单：
   - **桶 1 · 用户明确事实**（12 套收藏房源、3 条看房笔记）：默认建议保留进个人 Vault（含敏感字段仍须逐条确认）；
   - **桶 2 · AI 推断偏好**（“推测你偏好安静南向小区”）：**永不静默转正**，必须由用户勾选接受/丢弃/暂存；
   - **桶 3 · 临时运行缓存**（检索缓存、会话上下文、临时面板）：默认彻底清除。
   - 用户确认后：CAS 原子推进 `generation`（目标 P95 ≤ 2 秒在 PEP 网关阻断所有旧 Lease）、取消 `dsh-schedule` 定时承诺、排空在途请求、控制器以独立受限身份落盘用户确认的桶 1/2 数据、**Finalizer 协调器**核验本地零残留（并诚实披露外部不可逆影响），最后原子落盘不可逆 **`DESTROYED` 墓碑**。报销分身 B 全程零影响。

---

## 五、向 DSH 内核提出的极简诉求（最小侵入面）

我们刻意将对内核的诉求压到最小、最通用，且全部向后兼容（不挂载上层插件时，行为与今天 100% 一致）：

| 编号 | 涉及核心包 | 建议开放的通用缝隙（Seam） | 为什么对 **所有 DSH 用户** 都有价值 |
|---|---|---|---|
| **1** | `packages/core/agent` | **命名/参数化多工厂注册 + `generation` 版本号 + 墓碑检查** | 直接呼应运行时引擎切换需求（如 Discussion `#7245`），并防止迟到回调复活已销毁会话 |
| **2** | `packages/core/agent` | **可选多阶段 `dispose()` 瀑布钩子**（`before-dispose` → `revoking` → `draining` → `verifying` → `disposed`） | 让外部沙箱、MCP 会话、定时任务等插件都能参与异步核验清理，而非假设同步退场 |
| **3** | `packages/core/tools` & `scope` | **工具执行上下文透传元信息**（`instanceId`、`generation`、可选 `contract` 标签） | 无需 fork `dsh-tools` 即可挂载零信任 PEP 策略网关、托管凭据注入与出站白名单拦截 |
| **4** | `packages/core/session` | **带乐观锁版本的权威状态投影命令缝隙**（`expectedRevision`、`commandId`） | 让任意 `client-ui-cordis` 动态界面都能复用 `session-projection` 与模型循环共享强一致结构化状态 |

其余全部能力（个人数据 Vault、ABAC、敏感计算下沉、变更分类器、能力契约、L0–L3 缺口补齐、Trust Dashboard、三桶卸载 UI）**100% 放在内核之外**，作为 `@deepseek-ai/dsh-personal-bundle` 的可插拔 Cordis 插件演进。

---

## 六、五条架构红线与诚实边界

我们刻意回避不切实际的“全能黑盒 Agent”叙事，明确以下工程红线：
- **隔离话术红线**：共享推理服务下只承诺工具/数据/上下文/沙箱隔离，绝不虚承诺“模型级物理隔离”。
- **同意不可代理红线**：一切跨类授权与敏感放行必须经用户通过 `dsh-user-approval` / Dashboard 确认，分身永不得自我授权。
- **推断不污染红线**：AI 推断默认留在桶 2，永不静默升级为 `user_fact`。
- **销毁边界诚实红线**：严格区分“平台完全可控并核验清零的本地资源”“尽力撤销的第三方 OAuth/会话”与“无法单方撤回的外部现实副作用”。
- **数据源诚实红线**：受限商业孤岛数据源无法凭空生成连接器，缺口必须透明降级。

---

## 七、分阶段验证与贡献路线（先外部 PoC，再小步提 PR）

我们**并不**期望官方一次性接收庞大改动，而是按三步务实推进：

1. **Phase 0（基于当前 DSH 的外部 PoC）**：先完全在内核之外，基于现有 `cordis.patch.yml`、`dsh-scope`、`dsh-user-approval` 与 `client-ui-cordis` 跑通最小双分身闭环（找房 + 报销 + Trust Dashboard + 三桶卸载 + 本地 Vault），用真实代码验证与当前 `packages/core/*` 的摩擦点。
2. **Phase 1（拆分为独立小 PR 提交核心缝隙）**：就 Seam 1–4 分别提交小而美的 RFC/PR，配套单元测试与故障注入销毁测试（Chaos Teardown）。
3. **Phase 2（社区 Profile `@deepseek-ai/dsh-personal-bundle`）**：沉淀 5 组可插拔插件、真实外部 MCP/地图连接器、L2 受限规则/面板生成与公开评测基准。

---

## 八、最想请教 DeepSeek Harness 维护者的 4 个问题

1. **多工厂与实例墓碑**：`AgentRegistry` 向命名/多工厂 + `generation` 墓碑演进，是否契合官方对 `#7245` 等议题的长期规划？还是官方更倾向把这一层完全放在 `dsh-agent` 之上的编排插件里？
2. **异步销毁 Finalizer 钩子**：`dsh-agent` 是否愿意在 `AgentHandle.dispose()` 上暴露可选的多阶段瀑布生命周期钩子，让托管外部资源/定时任务的插件可参与核验清理？
3. **动态面板的状态同步通道**：在 `client-ui-cordis` / `cordis-client-runner` 体系下，`session-projection` 是否是官方推荐的双向结构化状态同步通道，还是已有新的 host↔client 协议规划？
4. **个人主权 Vault 抽象**：官方生态对一个轻量的三角色 `dsh-vault` 抽象缝隙是否感兴趣，还是建议先完全以第三方社区 Cordis 插件包形式孵化？

👉 **完整的 TypeScript 服务接口定义、Cordis 插件依赖图、`cordis.patch.yml` 分层配置示例、生命周期状态机、Vault/ABAC 数据结构与故障注入验证指标，请参阅配套详细技术方案：[02-rfc-architecture-zh.md](./02-rfc-architecture-zh.md)。**
