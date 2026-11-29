# 文档状态与开发依据

设计索引基线为 2026-11-18 的 V1.2 修订2，目录沿用 `spec-v1`。2026-10-28 补充分层、研究诊断以及约束完整性、授权/有序消费和验收边界。2026-10-30 增加概念、端到端时序及验收映射。2026-11-02 按 agent-service 实际源码细化逻辑架构、Host 和应用接入、来源及使用控制、确定性路径与验收变体。实现进度见[开发交接说明第 1 节](cross-computer-handoff.md#1-当前到底交付了什么)。

2026-11-08新增[Anthropic Agent Memory设计评估](../research/anthropic-agent-memory-review.md)，随后按授权将写入策略可选对照、后台维护成本及摊销口径补入04，在06中明确定向派生复核属于C并同步既有验收变体。继续采用修订2，API、数据模型、首发A及现有数值门槛不变；未启用扩展不成为首发前置。

2026-11-09在[00§4.1.1](spec-v1/00-boundaries-and-invariants.md#411-各层的构建与维护机制)补各层筛选、构建、更新与维护机制及偏好示例，在[§4.5.1](spec-v1/00-boundaries-and-invariants.md#451-llm与prompt的职责)补LLM/prompt、dreaming职责和Anthropic分层对照。仅解释已有合同，不新增接口、数据对象、首发范围或已交付模板。

2026-11-10新增[Agent Memory七模块文章评估](../research/agent-memory-seven-modules-review.md)，对照用户提供的本机HTML及LangChain官方资料；随后按用户授权补[00§4.1.3分类/职责说明](spec-v1/00-boundaries-and-invariants.md#413-agent信息来源与记忆分类维度)、[§4.5.3反馈诊断](spec-v1/00-boundaries-and-invariants.md#453-反馈诊断与受控修订)，以及[04§5.5既有验收变体](spec-v1/04-evaluation-and-acceptance.md#55-记忆触发偏好与事件身份的固定变体)和[§6.3.1归因与修复报告](spec-v1/04-evaluation-and-acceptance.md#631-反馈诊断与修复报告)。API、数据模型、首发范围及数值门槛不变，尚未实现夹具或服务。

2026-11-13新增独立[Mem0专项调研](../research/mem0-focused-research.md)，按固定源码区分OSS、Platform、自托管REST和官方/社区Agent集成，给出部署、SDK/API、Pi、OpenCode V1/V2及DeepSeek Harness接入路径，并核对授权和删除边界。仅新增研究依据，现行合同、首发范围及实现状态不变。

操作步骤另见[Mem0自托管部署Handbook](handbooks/mem0-self-hosted-deployment.md)和[agent-service接入Handbook](handbooks/mem0-agent-service-integration.md)：附独立部署模板与手动HTTP检查脚本，按agent-service实际`6870e7346d98ef193de51e8f328e1f967066da2a`核对现有接点。它们是实验/接入指南，不是现行Memory API合同或已完成部署、集成的证明。

2026-11-18在[Mem0接入Handbook第6节](handbooks/mem0-agent-service-integration.md#6-路线b的runtime实施步骤)补充宿主规则、主Agent与抽取LLM的分工，检索/写入决策、每turn/step调用频率、同轮读写顺序、AgentLoop时序及固定源码改造位置。首次召回、循环内补查和来源任务写入分别编排；动态适配器、持久队列及生命周期能力仍待开发。

2026-11-15新增[Mem0生产环境部署Handbook](handbooks/mem0-production-deployment.md)和[远程中间件部署样例](handbooks/examples/mem0/production/README.md)：给出远程PostgreSQL、TLS、固定镜像、独立迁移和生产运维步骤，单独列出PG history/messages、配置发布、幂等／并发及删除栅栏等多实例待开发改造。原版仍有SQLite本地状态；未执行真实部署或改造引擎，不构成多副本已验收的证明。

[Mem0与本项目设计对比](../research/mem0-design-comparison.md)进一步区分已覆盖能力、可优先落实的工程材料与需要效果证据的扩展；当前建议不改API、数据模型、A/B/C和验收门槛。

2026-11-15新增[agent-service记忆接入Hook与时序地图](handbooks/agent-memory-hook-integration.md)，按现行合同和agent-service固定`6870e734`核对读取、来源写入、记忆修订、业务更正、交付及失效接点，附每轮接口计数和两张完整时序图；2026-11-16复核并澄清fence关闭条件、计数前提及更正前validate顺序。它是说明性接入地图，不新增公共协议或实现能力。

2026-11-16新增[Hindsight专项调研与现行方案评估](../research/hindsight-design-review.md)，固定`b92ceb1`、API-slim 1.2.1，补核自动归纳/更新、派生新鲜度、时间范围召回、中文配置、幂等/删除及服务端scope扩展。建议优先借鉴writer与任务实现、诊断和公平对照；现行合同、检索基线、首发范围及数值门槛不变，未部署或调用真实模型。

2026-11-18新增[Hindsight开源自部署Handbook](handbooks/hindsight-self-hosted-deployment.md)和[agent-service接入Handbook](handbooks/hindsight-agent-service-integration.md)，并在研究中补核心架构理念。沿用固定Hindsight 1.2.1及重新核对的agent-service源码，说明配置、操作、调用流程、PoC与正式接入的待开发边界；文档与部署样例不构成已完成部署或服务实现。

同日在[Hindsight接入Handbook第7节](handbooks/hindsight-agent-service-integration.md#7-路线b的待开发工作包)补充宿主规则、主Agent与抽取/归纳模型的分工，recall/retain决策、turn/step频率、AgentLoop时序及固定源码改造位置。retain提交、operation轮询、后台归纳与可选reflect分别计数；说明POC文档后过滤和正式来源排除的差异，动态适配及完整生命周期仍待开发。

同日新增[Hindsight生产环境部署Handbook](handbooks/hindsight-production-deployment.md)：说明远程PostgreSQL及检索扩展、TLS与密码文件、远程模型、独立迁移、API/worker分离和多实例运维。原版共享PG任务队列与多worker能力按固定源码说明，未知付费调用、业务授权和完整生命周期另列边界；生产样例仍待隔离环境实际验收。

2026-11-27 补充 [Agent 与记忆系统的 Dreaming 实现调研](../research/agent-memory-dreaming-survey.md)，对照十个项目的触发、来源、写回和审计。对本项目的映射见 06 的 C 阶段复核和 002 单主题回顾草案。

**整体方案从[V1整体方案与开发入口](spec-v1/README.md)开始；核心使用00–04，持久聊天接入另执行06，不使用下面两份历史方案的接口草案。**

第一次人工阅读或准备会议介绍，直接看[新手阅读与会议分享](spec-v1/README.md#0-新手阅读与会议分享)：包含建议顺序、具体章节、案例与讲解时间，不需要先通读全部分册。

跨电脑或新会话接手先看[开发交接说明](cross-computer-handoff.md)第 1–7 节，然后使用[可复制的接续 Prompt](continuation-prompt.md)。

| 文档 | 状态 | 用法 |
|---|---|---|
| [整体方案与开发入口](spec-v1/README.md) | 当前 | 架构概览、首发切片、按职责选择开发文档 |
| [STDD/SDD 项目入口](stdd/project.md) | 协作流程 | 角色导航、变更草稿、实施方案与验收证据 |
| [00 边界与架构](spec-v1/00-boundaries-and-invariants.md) | 当前合同 | 组件职责与部署、agent-service具体映射及三类链路、内部L0–L3分层、不变量及授权 |
| [01 数据模型](spec-v1/01-data-model.md) | 当前合同 | 来源、记忆、证据、版本、索引和删除 |
| [02 API合同](spec-v1/02-api-contract.md) | 当前合同 | 参数、权限、回执、错误及首发接口切片 |
| [03 Agent时序与恢复](spec-v1/03-agent-sequences-and-recovery.md) | 当前合同 | Host/记录应用的实际接入与缺口、端到端时序、状态机、失败恢复及消费者清理 |
| [04 评测与验收](spec-v1/04-evaluation-and-acceptance.md) | 当前合同 | 适用测试、效果门槛、P0/P1及交付出口 |
| [05 整体审查记录](spec-v1/05-review-notes.md) | V1.1历史决策说明 | 保留上轮审查来历，不是额外接口合同 |
| [06 持久聊天摄取与补偿](spec-v1/06-history-ingestion-and-repair.md) | 当前扩展合同 | 聊天Adapter、当前宿主来源/控制映射、在线/离线同源、回填/修复/重抽、删除与任务验收 |
| [07 V1.2整体审查记录](spec-v1/07-v1.2-review.md) | 当前决策说明 | 修订1/2闭环问题、首发裁剪和验证边界，不另定义接口 |
| [独立记忆服务技术与产品方案](独立记忆服务技术与产品方案.md) | 开发合同已废止，历史参考 | 保留早期研究推导、产品假设和原设计评审，不据此实现旧API/台账 |
| [点滴demo调用链与完备性补充](点滴demo调用链与完备性补充.md) | 开发合同已废止，历史参考 | 保留demo核对和早期缺口分析，“尚待冻结”等结论只对应当时 |

MemoryService主要依据01＋02＋04，Agent/MemoryAdapter依据02＋03＋04，产品前后端依据00＋03及04适用集成用例；所有模块共同遵守00。

点滴A的原生聊天身份及持续生命周期控制已在01–03定义，不随history开关后置。启用历史扫描/补偿时，History Adapter及worker另按06开发，遵守01/02来源与权限，并通过04及06的适用验收。05保留V1.1审查来历，07记录V1.2修订1/2；两份审查记录都不另立接口合同。

历史文档保留原文件名及历史正文，便于追溯并保持链接有效。后续设计变更只维护spec-v1的相关合同并同步验收；不把历史文档更新成第二份现行方案。`research/`同样属于带版本的研究依据，不是开发规范。

2026-10-28新增一手核对入口：[上下文退化与GRPO/Agentic RL](../research/papers-frontier-notes.md#11-2026-10-28-上下文退化与学习策略补核)、[Hy-Memory论文/模型/SDK与CMB](../research/targeted-gaps-notes.md#6-2026-10-28-hy-memory官方资料核对)、[Mem0/Letta/Graphiti/MemOS版本与能力边界](../research/memory-frameworks-notes.md#7-2026-10-28-四条锚点路线重新核对)。现行吸收集中在00§4.5、01§5.3、04§6.4及G14/G15；未执行论文复现或模型测试。
