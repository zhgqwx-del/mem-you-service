# Agent 与记忆系统的 Dreaming 实现调研

于 2026-11-27 核对，2026-11-28 复核（America/Los_Angeles）。这里的 Dreaming 指独立于当前回复的记忆处理任务。任务在会话之外或步骤之间读取已有材料，形成可供后续会话复用的记忆、索引或经验。它可以由事件、定时器或人工触发。历史召回、当前会话压缩和会话结束时的一次抽取各自也有价值，以下按实际读写流程区分。

## 已核实的产品与实现

| 系统 | 功能与状态 | 触发、输入与写回 | 一手依据 |
|---|---|---|---|
| ChatGPT | 闭源产品，官方 Dreaming V3 | 后台使用过去聊天持续综合个性化状态。后续对话消费，用户可查看和修订摘要 | [OpenAI 发布说明](https://openai.com/index/chatgpt-memory-dreaming/)、[记忆控制说明](https://help.openai.com/en/articles/8590148-memory-in-chatgpt) |
| Claude Managed Agents | 闭源托管 API，Dreams 研究预览 | 调用方提交现有记忆库和 1–100 个历史会话。异步处理后产出独立新库，由调用方选择挂载 | [Dreams API](https://platform.claude.com/docs/en/managed-agents/dreams) |
| Claude Code | 闭源编码 Agent，维护者确认部分版本提供 Auto-dream | 已开放的客户端后台整理项目 Auto Memory，入口见 `/memory`。具体作业调度、读写规则和可用范围公开程度有限 | [维护者说明](https://github.com/anthropics/claude-code/issues/39135)、[Auto Memory 文档](https://code.claude.com/docs/en/memory) |
| OpenClaw | 开源 Agent，内置 Dreaming | Gateway 管理周期任务。从近期日志、检索信号及合格会话筛选候选，只有 Deep 晋升到 `MEMORY.md` | [Dreaming 文档](https://docs.openclaw.ai/concepts/dreaming) |
| Letta Code | 开源 Agent，内置 Dreaming | 步数或上下文压缩触发后台子 Agent 复查近期会话，以 Git 工作树编辑并合入 MemFS | [Dreaming 文档](https://docs.letta.com/configuration/memory)、[工作树源码](https://raw.githubusercontent.com/letta-ai/letta-code/main/src/agent/memory-worktree.ts) |
| Grok Build | 开源编码 Agent，内置 Dream | 回合后捕获 observations，后台或手动 `/dream` 把它们合入 workspace 或 global 主题文件 | [官方发布说明](https://x.ai/news/grok-build-memory)、[记忆与 Dream 文档](https://raw.githubusercontent.com/xai-org/grok-build/main/crates/codegen/xai-grok-pager/docs/user-guide/13-memory.md) |
| Honcho | 开源记忆服务，Dreamer 与 Dream Histories | 按观察者和被观察者维度调度，对显式结论做进一步推理，更新 conclusions 和 peer card。支持查询执行历史 | [v3.6.0 实现说明](https://github.com/plastic-labs/honcho/blob/v3.6.0/CLAUDE.md)、[Dream Histories](https://honcho.dev/blog/dream-histories) |
| MemOS | 开源记忆服务，早期社区版 Dream CE 插件 | 新增记忆 ID 累积达阈值，或 API 手动触发。按主题召回，再生成洞察及梦境日记，按规则写入图存储 | [插件源码](https://github.com/MemTensor/MemOS/blob/main/src/memos/dream/plugin.py)、[Dream CE 架构](https://github.com/MemTensor/MemOS/discussions/2070) |
| AgentScope ReMe | 开源记忆系统，`auto_dream` | cron 或手动运行，扫描目标日与前一日的变动笔记，抽取并并入带来源的 `digest/` 文件 | [v0.4.2.3 实现说明](https://github.com/agentscope-ai/ReMe/blob/v0.4.2.3/docs/en/auto_dream.md)、[固定配置](https://github.com/agentscope-ai/ReMe/blob/v0.4.2.3/reme/config/default.yaml) |
| Mem0 Platform | 托管记忆服务，官方 Dream | 写入时判定合并和替代。另按项目开启后台 Synthesis，从同一用户的相关记忆合成模式记忆 | [Dream 文档](https://docs.mem0.ai/platform/features/dream)、[工程说明](https://mem0.ai/blog/dream-background-memory-consolidation-for-ai-agents) |

## 闭源产品的后台记忆

### ChatGPT Dreaming V3

OpenAI 将 2025 年 4 月引入的第一版描述为对显式 saved memories 的补充。系统在后台参考多个旧对话，提取用户自然提及的上下文并更新记忆。2026 年 6 月 4 日公布的 V3 以这一流程作为改进版记忆的基础，让后续对话使用持续更新的记忆状态。例如，计划中的旅行会随时间从未来计划变成过去经历。公开资料披露了跨会话综合、信息更新和使用方式。任务频率、扫描边界、索引格式和内部写入协议未知。 [OpenAI 发布说明](https://openai.com/index/chatgpt-memory-dreaming/)

Memory Summary 是这份内部状态的用户可见摘要，用户可修订、补充或指示后续少提某信息。回答下方的 Sources 在适用时展示聊天、文件等部分个性化依据。隐藏一项与删除原始来源是两个操作。产品支持的控制项按账号体验而异。 [记忆控制与来源说明](https://help.openai.com/en/articles/8590148-memory-in-chatgpt)

### Claude Managed Agents Dreams

调用方为一次 dream 选择一个记忆库、1–100 个历史会话、受支持的模型及可选指令。后台先克隆输入库，随后读取历史 transcript，合并重复、修订过时或矛盾条目并提炼新洞察。状态由 `pending` 到 `running`，最终进入 `completed`、`failed` 或 `canceled`。执行时可订阅底层 session 的事件，查看流程读取和写入了什么。输入保持原样，输出存在独立 memory store。成功后由调用方检查并挂载到后续会话。失败或取消也可能留下部分输出，输入在运行中不可用会导致任务失败。 [Dreams API 与生命周期](https://platform.claude.com/docs/en/managed-agents/dreams)

Anthropic 另有可自建的 Cookbook。先把已完成会话导出成只读 transcript，按 transcript 分配 analyzer，再用 organizer 整理文件、链接和索引，并检查 transcript 覆盖。示例的夜间 cron 拉取上次运行以来的会话，Dream 工作流原地更新库，消费 Agent 只读挂载。这个示例公开了可编排的分工，托管 Dreams API 则提供独立输出库。 [动态工作流 Cookbook](https://platform.claude.com/cookbook/managed-agents-cma-dreaming-with-a-dynamic-workflow)

Anthropic 的研究将 transcripts、记忆笔记、wiki 等表示及预注入上下文分别看待。交互时先留原始事件及随手笔记，Dream 再回看原文纠错，重组主题表示并调整未来的预注入内容。在其企业语料实验中，25 道题按评分项计算，单用搜索为 53%，wiki 与搜索组合的最高结果为 61%，单用 wiki 的最高结果为 48%。这一实验支持保留回查原文的路径，分数只适用于对应模型、语料和评法。 [Anthropic 记忆研究](https://www.anthropic.com/research/components-of-agent-memory)

### Claude Code Auto-dream

官方文档描述的 Auto Memory 是按项目保存的本地笔记。`MEMORY.md` 的前 200 行或 25 KB 可在启动时进入上下文，主题文件按需读取。维护者另在官方仓库说明，已开放的 Auto-dream 由 `/memory` 控制，启用后自动在后台巩固，旧版曾展示的手工 `/dream` 提示已移除。11 月仍有用户报告其账号未显示 Auto-dream。这里能确认后台巩固与项目笔记机制，公开资料不足以确认普遍可用的时间和会话数门槛，也不足以确认所有版本统一读取哪些原始会话。 [Auto Memory 文档](https://code.claude.com/docs/en/memory#auto-memory)、[维护者答复](https://github.com/anthropics/claude-code/issues/39135)、[11 月可用性报告](https://github.com/anthropics/claude-code/issues/108074)

## 开源 Agent 的记忆写回

### OpenClaw 的三级晋升

`memory-core` 当前文档标注默认启用 Dreaming。Gateway 管理 cron，SQLite 保存近期召回、阶段信号、摄取 checkpoint 与锁。Light 整理最近的短期材料、去重并分层留候选。REM 提取主题与反复出现的线索，并给后续排序记录强化信号。Deep 用加权分数、最少召回次数和不同查询数筛选，复核来源当前性，再写到 `MEMORY.md`。 [Dreaming 文档](https://docs.openclaw.ai/concepts/dreaming)

持久会话自动摄取限定可信的交互会话，剔除运行时标记的已召回片段，避免一条推断被反复召回后累积成新证据。候选过门槛后，LLM 提出新增、合并或替代决策，程序限制写入内容、来源和预算。改写前有 SQLite 备份，`DREAMS.md` 记录人可读的结果与差异。Dream Diary 的叙述不会回流成为晋升依据。另有显式 `session-backfill` 将旧 transcript 放入普通候选路径，历史补采范围和删除条件独立核对。 [Dreaming 与准入](https://docs.openclaw.ai/concepts/dreaming)、[来源与忘记](https://docs.openclaw.ai/concepts/memory-provenance)、[CLI 回填](https://docs.openclaw.ai/cli/memory)

### Letta Code 的 Git 工作树

通过 `/sleeptime` 或应用中的 Dream 设置，按完成步骤数或上下文压缩触发。后台子 Agent 回看近期会话，在独立 Git worktree 中更新记忆文件，提交后合入主记忆分支。可选的 Agent review 让主 Agent 在第二次后台会话里检查和修订分支。源码也有直接 Git 合并路径，遇到冲突会中止合并并清理工作树，使 transcript 可以重试。根目录长期信息注入上下文，深层文件按需查阅。Git 提供文件级差异和历史，原消息到单条推断的可撤回依赖仍需应用自己记录。 [Dreaming 设置](https://docs.letta.com/configuration/memory)、[MemFS](https://docs.letta.com/concepts/memfs)、[工作树合入源码](https://raw.githubusercontent.com/letta-ai/letta-code/main/src/agent/memory-worktree.ts)

Letta 与 UC Berkeley 等合作的早期 Sleep-time Compute 研究展示的是另一种架构。主 Agent 负责对话与业务工具，独立 sleep-time Agent 获得共享 core memory blocks 的编辑能力，在空档把原始上下文预处理成未来请求可用的上下文。论文评估的是预计算如何改变响应时计算和准确率，不能直接用作 Letta Code 文件维护或个人记忆的质量指标。 [Letta 研究解读](https://www.letta.com/blog/sleep-time-compute/)、[Sleep-time Compute 论文](https://arxiv.org/abs/2504.13171)

### Grok Build 的观察收件箱

当前 Memory v2 在回合完成后异步捕获值得保留的观察。工作区和全局 scope 各自存储 Markdown，新的观察先进入 `observations/_inbox/`，后台 Dream 或 `/dream` 将它们归入 `topics/`。后续会话先加载有界目录，再按任务打开对应主题。手动调用的实现区分租约已占用、恢复中断任务、失败待重试和只运行计划的 shadow 状态。 [发布说明](https://x.ai/news/grok-build-memory)、[记忆文档](https://raw.githubusercontent.com/xai-org/grok-build/main/crates/codegen/xai-grok-pager/docs/user-guide/13-memory.md)、[手动 Dream 实现](https://raw.githubusercontent.com/xai-org/grok-build/main/crates/codegen/xai-grok-shell/src/extensions/memory.rs)

同仓库仍保留 legacy memory。其 `[memory.dream]` 用时间和新会话数双门槛，文档默认值分别为 24 小时和 5 个会话，另用锁避免重入。实现有输入长度上限，只清理本次成功覆盖的日志。两代记忆的开关与配置分开，这组默认值对应 legacy 路径。 [版本与配置](https://raw.githubusercontent.com/xai-org/grok-build/main/crates/codegen/xai-grok-pager/docs/user-guide/13-memory.md)、[legacy Dream 源码](https://raw.githubusercontent.com/xai-org/grok-build/main/crates/codegen/xai-grok-memory/src/dream.rs)

## 记忆服务的异步推理

### Honcho Dreamer

前段 Deriver 从消息抽取显式 conclusions。Dreamer 是单独的后台任务，可通过 scheduler 或显式入队触发。按观察者与被观察者对应的 collection 调度，再由不同专长的 Agent 推理。架构说明中先选值得扩展的结论，演绎阶段基于显式结论推出可推得的知识，归纳阶段结合上述材料提炼反复出现的模式。可检索消息和已有 conclusions、创建或移除 conclusions，并维护 peer card。结论之间的前提和下游链接可以形成推理链。v3.6.0 中按 surprisal 选样所需依赖是 Docker 构建时的可选项。 [v3.6.0 架构说明](https://github.com/plastic-labs/honcho/blob/v3.6.0/CLAUDE.md)、[调度器源码](https://github.com/plastic-labs/honcho/blob/v3.6.0/src/dreamer/dream_scheduler.py)、[发布说明](https://github.com/plastic-labs/honcho/releases/tag/v3.6.0)

Dream Histories 在每项改动的事务中记录变更，可按 peer 列出 run，检查其新建和移除的结论、前提及 peer card 变化。失败或中断也能看到已经提交的部分，因此 run 状态与实际生效改动可以分别审计。v3.6.0 默认保留完整变更 30 天，过期后只保留仍存在的已创建结论关联，无剩余关联的 run 会被清理。v3.7.0 将 `DREAM_HISTORY_RETENTION_DAYS` 的默认值改为空缺，定期清理只在配置保留窗口时执行。删除结论、所属会话或工作区仍会移除关联的历史信息。 [Dream Histories](https://honcho.dev/blog/dream-histories)、[v3.6.0 配置](https://github.com/plastic-labs/honcho/blob/v3.6.0/src/config.py#L1415)、[v3.7.0 变更记录](https://github.com/plastic-labs/honcho/blob/v3.7.0/CHANGELOG.md#370---2026-11-24)

### MemOS Dream CE

插件在 `add.after` 按 `mem_cube_id` 累积新增记忆 ID，过阈值后把 signal snapshot 投给 scheduler，经 `DREAM_EXECUTE` 执行。手动入口是 `POST /dream/trigger/cube`。`MotiveFormation` 用新增记忆识别跨对话重复主题和未解决问题，`DirectRecall` 以这些来源记忆的向量为锚召回相关 `UserMemory`、`LongTermMemory`。`ConsolidationReasoning` 依据两组材料提出有理由的 `DreamAction`，正常推理路径生成洞察候选。摘要阶段将同一次推理包装成可读日记，无需另调模型。 [模块说明](https://github.com/MemTensor/MemOS/blob/main/docs/en/open_source/modules/dream.md)、[触发源码](https://github.com/MemTensor/MemOS/blob/main/src/memos/dream/hooks.py)

持久化层执行受支持的图存储操作并写 Dream Diary。模块文档要求写入动作提供可以回答什么具体问题的理由，洞察可服务于后续召回。这个理由是模型产物，应和原始证据分开理解。社区版仍在演进，信号累加器在内存中，官方模块说明也将派生产物的定期维护列为待实现。 [持久化与维护说明](https://github.com/MemTensor/MemOS/blob/main/docs/en/open_source/modules/dream.md)、[Dream CE 架构讨论](https://github.com/MemTensor/MemOS/discussions/2070)

### ReMe 的日记增量蒸馏

`v0.4.2.3` 的默认配置安排每日 23:00 运行，也可通过 `reme auto_dream` 指定日期、窗口和偏好。Extract 默认扫描目标日和前一日的索引与 Markdown，依据 Dream 专用目录记录的文件修改时间选择改动文件，把窗口内相近内容合并为带来源路径的记忆单元。Integrate 为每个单元召回相关 digest 文件，再判定新建、补强或更新，写入 `digest/procedure/`、`digest/personal/` 或 `digest/wiki/`，保留来源与 wikilink。Finish 只推进成功路径的 checkpoint。失败或在执行中再次修改的文件，需在后续运行的扫描窗口内重新扫到才会处理。 [固定流程说明](https://raw.githubusercontent.com/agentscope-ai/ReMe/v0.4.2.3/docs/en/auto_dream.md)、[固定配置](https://raw.githubusercontent.com/agentscope-ai/ReMe/v0.4.2.3/reme/config/default.yaml)

### Mem0 Platform 的条目生命周期与模式合成

Platform 把 Dream 拆成三种操作。Merge 和 Supersede 在新增记忆的抽取与写入期间执行，以条件写入更新旧条目的生命周期和指向新条目的引用。默认读仍返回标明已被替代的条目，隐藏已合并的重复条目。`latest_only=true` 只返回活跃条目，`include_merged=true` 可查看被合并的历史。平台声明跳过有 `immutable` 或 `exclude_from_dream` 标记的条目。 [Dream 文档](https://docs.mem0.ai/platform/features/dream)、[工程说明](https://mem0.ai/blog/dream-background-memory-consolidation-for-ai-agents)

真正独立运行的 Synthesis 按项目选择启用，按用户调度。当前文档给出的用户门槛是至少 20 条记忆，Pro 每 7 天，Enterprise 默认每日且可配置。只处理启用后产生的合格输入，按相似性分组，从多条独立观察生成新的模式记忆，保留支持它的记忆 ID。可在面板查看运行及来源。这里描述的是托管实现。Mem0 另有 Pi Code 官方插件，提供 `/mem0-dream`、按时间及数量触发的自动整理和 pin 保护。自托管 OSS 引擎与这两条集成路径分别核对。 [后台调度说明](https://docs.mem0.ai/platform/features/dream)、[Pi 插件](https://mem0.ai/blog/introducing-the-mem0-plugin-for-pi-code)、[OSS 与平台对照](mem0-focused-research.md#23-oss-与-platform-能力对照)

## 相邻能力与可选插件

| 系统 | 已核实的实际流程 | 一手依据 |
|---|---|---|
| OpenAI Codex Memories | 两阶段的同类机制。后台先从已完成的 session rollout 提炼原始记忆及会话摘要，再由全局巩固更新本地 `MEMORY.md`、`memory_summary.md` 和可复用技能。巩固模板要求处理移除输入引起的旧派生。官方功能名为 Memories | [官方 Memories](https://learn.chatgpt.com/docs/customization/memories)、[当前巩固模板](https://github.com/openai/codex/blob/main/codex-rs/memories/write/templates/memories/consolidation.md)、[本仓库固定源码核对](agent-systems-notes.md) |
| Hindsight | 启用 Observations 时，`retain` 产生的合格事实可进入后台 consolidation，生成或更新 observations，保留来源与演进。按主题注册的 mental model 可配置在 consolidation 后异步刷新，后续可读取预计算结果或调用 `reflect` 进行推理 | [固定版本核对](hindsight-design-review.md)、[Mental Models](https://docs.hindsight.vectorize.io/cloud/mental-models/) |
| Hermes Agent | 内置 background review 审视当前会话快照，Curator 维护技能。另有第三方 `dreaming` provider，记录 transcript 和即时笔记，离线复核后重写链接 wiki 与短索引，并保留未巩固 transcript 的搜索路径 | [内置记忆](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory)、[Curator](https://hermes-agent.nousresearch.com/docs/user-guide/features/curator)、[Marketplace 插件](https://hermes-agent.nousresearch.com/marketplace/dreaming) |
| OpenViking `ov dream` | 官方仓库的手工示例技能。读 OpenClaw 保留的会话，按每会话游标增量上传，有新消息再 commit，`ov recall` 另走召回。这个命令的职责是同步并提交增量 | [示例技能](https://github.com/volcengine/OpenViking/blob/main/examples/skills/ov_dream/SKILL.md)、[同步实现](https://github.com/volcengine/OpenViking/blob/main/examples/skills/ov_dream/scripts/dream.py) |
| DeepSeek Harness 插件 | 第三方 `dsh-agent-memory` 从有类型的会话事件生成带来源的候选。后台按间隔、会话数和锁合并重复、替代冲突、归档过时条目并刷新续聊摘要。候选确认与投影由插件管理 | [插件源码与说明](https://github.com/findshan/dsh-agent-memory)、[作者在上游仓库的发布](https://github.com/deepseek-ai/deepseek-harness/discussions/2061) |
| Gemini | 官方确认使用过去聊天做个性化。Google Research 另有 sleep framework，在周期性训练阶段巩固知识到模型参数。两份公开材料对应不同对象，Gemini 产品的后台记忆调度和写回尚未查明 | [Gemini 产品说明](https://support.google.com/gemini/answer/16598469)、[Google Research sleep framework](https://research.google/blog/the-sleep-framework-a-new-way-for-llms-to-retain-knowledge-in-continual-learning/) |

## MemoryService 的设计对照

从这些实现可抽出一条通用流程。决定成本、可靠性和质量的分界在输入的当前性、模型产物何时可召回，以及后台失败后可恢复到哪里。

```mermaid
flowchart LR
    A[授权来源及现有派生] --> B[按范围和增量水位选取材料]
    B --> C[后台抽取或归纳]
    C --> D[候选及证据依赖]
    D --> E[复核来源权限版本与人工修订]
    E --> F[发布记忆修订并更新检索视图]
    C --> G[运行与变更记录]
    E --> G
```

1. **能补漏的前提是读得到原始证据。** 只防重和压缩已有摘要，无法补回从未写入摘要的细节。Claude Managed Agents 复查 transcript，OpenClaw 显式准入和回填，Hindsight 从已抽取事实开始巩固。对点滴单主题回顾，可先用已摄取且当前授权的来源做有界取证，比较只用索引、只用派生、派生加原文回查三路对结果的影响。 [06 后台任务与复核](../docs/spec-v1/06-history-ingestion-and-repair.md)、[002 单主题回顾草案](../changes/002-single-topic-review/change.md)
2. **生成候选与生效之间要有一次当前性检查。** 独立输出库、Git 分支和条目级写回各有不同的发布粒度。点滴合同已定义精确 `source_id` 和版本依赖、修订头 CAS、`user_managed` 保护及删除与撤权门禁。后台模型返回支持、反例与候选修订，服务发布时逐条重新核验。已撤回的来源即使仍出现在旧快照或 Dream 日记里，也不能让对应派生再次生效。 [01 数据模型](../docs/spec-v1/01-data-model.md)、[06 定向派生复核](../docs/spec-v1/06-history-ingestion-and-repair.md#73-定向派生复核c扩展)
3. **看后续能否用对，以及这份记忆值不值得一直维护。** 区分显式偏好、可归纳规律和可执行技能。以中文时间范围、多个独立事件、反例、当期偏好与过期偏好做对照，分别统计可回答率、新引入错误、来源可回查、删除恢复和后台成本。事件真相、精确计数与趋势继续用产品后端的正式记录。 [00 记忆职责与边界](../docs/spec-v1/00-boundaries-and-invariants.md)、[04 维护成本与摊销](../docs/spec-v1/04-evaluation-and-acceptance.md#731-可选派生的维护成本与摊销)

上述架构对照供 C 阶段使用。已有 002 是用户主动发起的有界单主题回顾，能先测量取证和归纳的收益。是否周期运行、生成跨主题结论或持久化摘要属于后续独立决策。 [002 变更说明](../changes/002-single-topic-review/change.md)、[发布范围](../docs/spec-v1/README.md#3-首发切片与后置能力)

## 核对范围

本轮采用官方文档、项目维护者公开说明及公开源码。Honcho 的实现以 `v3.6.0` 为基线，另核对 `v3.7.0` 的历史保留策略。ReMe 固定到 `v0.4.2.3`。表中 OpenClaw 以当日文档为准，固定源码细节另见 9 月快照。Letta Code、MemOS 和 Grok Build 的源码链接指向本次查看的上游 `main`，尚未固定 SHA。微信公众号检索入口未返回可核验的文章正文。未部署这些项目或执行模型和基准测试。 [OpenClaw 固定版本核对](offline-memory-mechanisms.md)、[Letta 既有固定版本记录](memory-frameworks-notes.md)、[Anthropic 专项核对](anthropic-agent-memory-review.md)
