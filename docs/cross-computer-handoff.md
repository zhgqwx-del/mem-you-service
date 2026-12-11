# 跨电脑开发交接说明

最近核对日期为 2026-12-09（America/Los_Angeles）。换电脑时按第 1–7 节上手，再将[接续 Prompt](continuation-prompt.md)发给新聊天。第 8 节起是按日期保留的核查与交付记录。后续以实际 checkout 和[现行合同](spec-v1/README.md)为准。

## 1 当前到底交付了什么

Mono `DIANDI-013` 本机候选以 008 新增显式原生声明的持久派生队列、稳定槽位和精确授权取证。两级原生开关与独立控制日志属于同一启用条件。更正依靠另一条持久来源及版本 CAS，旧投影失效。删除或撤权继续使用原生会话控制，包含清理投影和压住未处理派生。 [范围与验证记录](../changes/014-native-chat-derivation/verification.md)

2026-12-09，Mono `DIANDI-012` 本机候选在 007 增加原生会话级删除、撤权门禁和 Memory 镜像正文清理。启用原生接入时必须使用独立控制日志。恢复以当前控制日志的独立检查点启动，重放完成后才开始监听。宿主可在补投之前检查会话门禁，并在旧库恢复时分页补做已知会话删除。原生正文仍不进入召回或派生。 [实施范围](../changes/013-native-chat-control/design.md) · [验证记录](../changes/013-native-chat-control/verification.md)

2026-12-09，Mono `DIANDI-011` 从 `DIANDI-010` 的本地 Memory 提交继续。本机实验在现有来源接口中注册可信聊天来源，按实际会话和消息绑定唯一计划，重送时复用原 operation。迁移 006 新增注册和身份绑定，实验默认关闭，证据接口不暴露原生正文。原生会话级删除、宿主副本清理和从旧备份恢复持续控制仍待实现。 [实验设计](../changes/012-native-chat-source-binding/design.md) · [验证记录](../changes/012-native-chat-source-binding/verification.md)

2026-11-25，Mono `DIANDI-001` 工作树在 `mono/DIANDI-001 / 496dac7183f15ab4858b1a94db091dafd27868d1` 完成首个 D1 子集。已提供独立 HTTP 服务及显式迁移，隔离 PostgreSQL 17.12 上的 7 条场景全部通过。范围包括可信来源写入、同键回执、有序导入、取证屏障及重启恢复。完整 D1 和真实产品接入分别跟踪。 [D1 实施方案](../changes/001-first-slice/tasks.md) · [验收记录](../changes/001-first-slice/verification.md)

2026-11-27 在本地 `main / be6acd0` 核对，首段实现的 `src/`、`db/migrations/`、`test/contract/` 和 `apps/record-service/` 已进入当前 checkout。复现时按[首段验收计划](../changes/001-first-slice/test-plan.md)准备专用 PostgreSQL 17 和合成资料。

DIANDI-001 的独立产品入口 `apps/record-service` 已用本地签名发行器、实际 Memory 和隔离 PostgreSQL 通过 AC08。仓内工作流已加入 `record-service-ac08`，远端候选运行和分支必需检查设置随发布核对。 [启动与身份配置](../changes/001-first-slice/record-service-design.md#启动和运行身份) · [产品侧验收](../changes/001-first-slice/verification.md#ac08-recordservice-交付验收)

换机以 [GitHub 仓库的 `main`](https://github.com/zhgqwx-del/mem-you-service/tree/main) 和实际 checkout 为准。STDD/SDD 从首次接入到本次升级的基线与验证证据见[第 40 节](#40-2026-11-18-stddsdd-接入)和[第 41 节](#41-2026-11-19-stddsdd-升级)。

| 内容 | 2026-11-19 历史快照 |
|---|---|
| 当前设计 | V1.2 修订2。项目规则随根目录 `AGENTS.md` 交接，现行合同、审查及研究入口见[文档索引](README.md) |
| STDD/SDD 协作 | 已接入 team 配置及 7 个 Codex 技能，升级至上游 v1.5.0，见[升级记录](#41-2026-11-19-stddsdd-升级)。克隆后可从[项目入口](stdd/project.md)接续，首个实施切片待确定 |
| 独立 MemoryService | 尚无服务源码、依赖清单/锁文件、应用配置样例、数据库迁移、启动入口或可执行的合同测试 |
| 第三方材料 | 已有 agent-service 接入说明，以及 Mem0 和 Hindsight 各自的单机和生产部署样例，含 Docker、Compose、环境样例、Mem0 手动检查脚本和 Hindsight 扩展初始化 SQL |
| 本仓库运行数据 | Git 中无本服务数据库、聊天导出、模型权重或评测数据包。外部服务的实际部署及数据另按需核对 |
| 验收证据 | 有合同用例和目标，以及既往文档、样例的静态或离线检查记录。独立服务合同测试、正式接入、真实中文质量、容量和恢复仍待执行 |

## 2 新电脑首次上手

换机前在旧电脑核对 `git status --short --branch`、`git worktree list` 和 `git rev-parse HEAD`。保存需要带走的修改，把关键聊天结论补进交接文档，再提交并推送到对应分支，记下分支名和 SHA。未提交修改、stash、未推送的提交和 worktree 工作目录留在旧机。

新电脑安装 Git 和 Codex，分别确认 GitHub 仓库访问权限和 Codex 登录。从准备存放项目的父目录，在 sh、zsh、Bash 或 Windows 的 Git Bash 中执行：

```sh
git clone https://github.com/zhgqwx-del/mem-you-service.git &&
  cd mem-you-service &&
  git status --short --branch &&
  git rev-parse HEAD &&
  git log -5 --oneline
```

若交接在其他已推送分支，可在 clone 时加 `--branch 分支名`。核对 checkout 是否包含交接提交。如果新电脑已有 checkout，先核对当前分支并保留未提交修改。本地工作已保存且需要更新时，对正确分支执行 `git pull --ff-only`。

随后：

1. 在 Codex 打开本地仓库根目录，启动在本机运行的聊天。若希望隔离当前工作区，可以选 Worktree。见 [OpenAI Docs：Codex 执行环境](https://learn.chatgpt.com/docs/environments/modes)。
2. 把[接续 Prompt](continuation-prompt.md)首个代码块粘贴到新聊天。可直接发默认的只读核查，也可把最后一行改成具体开发任务。
3. 只为具体任务准备外部 checkout、模型或数据库。外部路径可按第 5.4 节新建 `.local/context.md`，运行条件见第 6 节。

## 3 用仓库承接项目记忆

Codex 会读取仓库的 `AGENTS.md`。Codex Memories 按机器使用本地记忆存储。需要在新机延续的聊天结论、约束和未完成事项，应整理进 Git 跟踪的项目文件。见 [OpenAI Docs：AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)和 [Memories](https://learn.chatgpt.com/docs/customization/memories)。

| 信息 | 保存位置/处理方式 |
|---|---|
| 每次必须遵守的项目规则 | 根目录 `AGENTS.md`，保持简短 |
| 业务边界、协议、状态机及验收 | `docs/spec-v1/`，唯一现行合同 |
| 变更草稿、实施方案及验收证据 | [STDD/SDD 项目入口](stdd/project.md)及 `changes/<id>/`，引用现行合同 |
| 项目配套技能及初始化模板 | 7 个 Codex 技能、[init-stdd 分发包](../.agents/skills/init-stdd/SKILL.md)和版本记录 [`.stdd-version`](../.stdd-version)随仓库交接。运行环境与升级方式见[研发工作流](stdd/workflows.md) |
| 为什么作出取舍 | 05/07审查记录及带版本的 `research/` |
| 当前做到哪里、如何运行、尚缺什么 | 本交接说明；后续实现时及时更新 |
| 本次准备做什么 | 新聊天Prompt的“本次需求” |
| 新电脑本地路径 | 按新机实际位置重建可选的 `.local/context.md`，该目录由 Git 忽略 |
| Codex 个人配置 | 按需在新机恢复全局指令、自用技能、MCP 或插件授权。本仓库当前没有已跟踪的 `.codex/` 项目设置或 worktree 初始化脚本 |
| 密钥、账号授权、私有数据 | 通过各服务的安全渠道重新配置或恢复，实际值留在私密目录，勿放入 Prompt 或 Git |

换机无需复制整个 `~/.codex`。旧聊天即使能访问，也应通过新机实际 checkout 和文件核对工作状态。见 [OpenAI Docs：本地环境](https://learn.chatgpt.com/docs/environments/local-environment)。

## 4 按什么顺序恢复设计上下文

先读根 `AGENTS.md`、本文、[文档状态索引](README.md)和[整体开发入口](spec-v1/README.md)，再读[00边界与不变量](spec-v1/00-boundaries-and-invariants.md)。按本次任务继续：

| 工作 | 重点文档 |
|---|---|
| MemoryService | 01数据模型、02 API、04验收 |
| Agent / MemoryAdapter | 02 API、03时序/恢复、04验收 |
| 产品后端 / RecordService | 00、03及04的适用集成用例 |
| 聊天补采与补偿 | 01、02、06及04的能力验收映射 |
| 追溯首发裁剪 | 07审查记录；05属于上一轮决策说明 |
| 复核特定框架/产品 | 再按需阅读相应 `research/`，核对固定源码版本 |

需要保留的关键取舍如下，精确定义仍查现行合同：

- 正式记录、时间线和精确统计由产品后端负责；MemoryService提供有来源、有版本、可撤回的记忆与证据。模型说“已保存”不等于正式回执。
- 首发A是HTTP核心加一个点滴 `full_lifecycle` 适配器；可靠输入journal、稳定原生身份、同身份重送、持续删除/撤权及恢复都在A范围。关闭history不免除生命周期义务。
- B是可选的有界手工MySQL补采/部分修复；C包含自动发现/巡检/重抽等。MCP、search/facts、自动摘要、图及P1容量分别后置，不是A的隐含前置。
- owner与陈述对象、用户报告与正式事实/推断、各类时间分开；不猜单位、主体或更正目标。首发整源授权，混合域原文权限不足则拒返。
- 实时与补采共用稳定origin及原计划source/group；CAS、人工slot保护、有序屏障及失效门禁不可用文本相似去重替代。
- 所有入模记忆，包括工具补查结果，都需要依赖追踪。逻辑失效、物理清理、消费者清理分别回执；恢复旧备份前先恢复独立删除/撤权控制。
- 未知业务执行结果或付费模型结果先核对，不通过换key/换run盲目重调。未支持能力明确 `unsupported`。
- 设计中的准确率、延迟、容量和RPO/RTO均是待验证目标。服务单测、假模型通过不等于完整接入、真实中文效果或生产验收通过。

## 5 哪些外部材料不会随本仓库迁移

历史路径用于定位来源。本机的有效路径按第 5.4 节重建，外部代码按本次任务核对版本。本次只查文件存在性、公开样例和 Git 状态。

### 5.1 现有Agent项目：优先定位本机checkout

- 仓库：<https://github.com/zhgqwx-del/agent-service>，访问权限在新电脑单独配置。
- 历史聊天存储审计 commit 为 `5d38b2cd6307aab9c8dec2c475b1bebf886d8283`，2026-11-02 宿主细化采用 `ca24972f6094bbf48658e60113d19112290e2544`（第 14 节）。
- 2026-11-18 本机相邻 `../agent-service` 为干净 `main / 6870e7346d98ef193de51e8f328e1f967066da2a`。近期 [Hook 地图](handbooks/agent-memory-hook-integration.md)、[Mem0 接入](handbooks/mem0-agent-service-integration.md)和 [Hindsight 接入](handbooks/hindsight-agent-service-integration.md)采用该参考版本。新机可另行定位或 clone，仅在需要对应审计时才查固定版本。
- 原电脑位置：`/Users/zhangguoqiang/ai-workspace/claude-workspace/meetyou/agent-service`。
- 证据入口：[聊天存储审计](../research/chat-storage-audit.md)。

2026-10-28本机映射已确认：仓库根为 `/Users/zhangguoqiang/ai-workspace/codex-workspace/agent-service`；宿主为其 `apps/agent-runner`，运行内核为 `packages/core`。本机HEAD及已有修改见第10节，不沿用原机工作区快照；非敏感路径已保存到被忽略的`.local/context.md`。

需要源码集成时，先核对本机映射的checkout；尚未准备时才在自选父目录另行clone。取得之后先核对HEAD：

```sh
git clone https://github.com/zhgqwx-del/agent-service.git
git -C agent-service rev-parse HEAD
git -C agent-service status --short --branch
git -C agent-service cat-file -t 6870e7346d98ef193de51e8f328e1f967066da2a
```

不要求工作项目永远停留在旧commit。版本不同应重新核对适用源码；如需复现旧审计，可在不影响当前工作的独立checkout/worktree检查固定commit。现有 `memory-injection` 只是静态prefix/append，并未交付动态MemoryAdapter。

旧文档中的绝对链接映射到新项目根目录，再按相对路径和符号定位，例如 `packages/core/src/hooks/middleware.ts`、`packages/core/src/session/host.ts`、`examples/record-assistant/reference.ts`。旧行号只对应旧版本，不能机械沿用。

只有实际运行该 Agent 项目时才需要下面的环境。本次在 `6870e734` 复核 Node、pnpm、运维文档、部署样例和脚本入口。安装和启动步骤以 Agent 实际 checkout 为准。

| 项目 | 已确认入口/要求 |
|---|---|
| Node与包管理器 | `.node-version`为 `24.21.0`，`package.json`固定 `pnpm@12.5.1`；有 `pnpm-lock.yaml`，安装入口为 `pnpm install --frozen-lockfile` |
| 基础设施 | MySQL 8、经验证的Redis、持久Blob目录；`deploy/local/compose.yaml`提供 `mysql:8.0`、`redis:8`，MinIO属于可选S3测试 |
| 首次初始化 | 先读 `docs/operations/schema-bootstrap.md`、`development-and-ci-guide.md`、`local-and-deployment.md`，完成独立metadata、最小权限、authority及first-admin准备 |
| 配置样例 | `deploy/local/examples/runner.env.json`、`router.env.json`、`schema.env.example`、`first-admin.env.example`；根 `.env.example`不足以直接启动当前受限MySQL runtime |
| 验证入口 | `pnpm typecheck`、`pnpm build`；`pnpm test:record-assistant-reference`为transport double测试；`pnpm test:record-assistant-reference-mysql`需显式独占测试MySQL/Redis，使用FakeVendor |
| 启动入口 | `pnpm dev:runner` / `pnpm dev:router`存在，但必须先完成上述初始化和配置；普通启动只校验schema，不自动建库/迁移/授权 |

新电脑不能把面向原机已登记OWNER的 `pnpm experience:up` 当成通用安装步骤。数据库、Redis、Blob目录/命名空间、互联token、模型及加密密钥均需在新电脑按样例私下配置；本交接未复制这些值，也没有验证目标电脑的运行环境。

若要延续Agent已有会话，还需按该项目恢复方案迁移数据库、Blob与所需解密密钥，并核对协调命名空间等状态；创建全新开发实例与恢复原有数据是不同任务。本轮未核查原项目数据量、备份或恢复可用性，不能声称已有会话已经可跨电脑恢复。

### 5.2 原始demo和旧设计：可选参考材料

| 材料 | 原电脑位置 | 字节数 | SHA-256 |
|---|---|---:|---|
| 点滴demo HTML | `/Users/zhangguoqiang/Desktop/美柚产品和研发/点滴demo-1014.html` | 23128969 | `36afca26be359006cb40c3e25c9d4317a0582d7b5fec46f209730f7824fb314b` |
| 旧记忆层设计 | `/Users/zhangguoqiang/Desktop/meetyou/agent-runtime-方案/05-记忆层设计.md` | 43951 | `cf19f654ee744faf2924161659a9ddddb1ab95f331a7e21c972012ce0b66963f` |

只有复核产品原型或历史推导才需要另行传输这些文件。普通设计分析和独立服务开发可先用已保存的审计结论，缺原文件时明确“未重新核对原始材料”。demo含演示/mock数据，不是真实聊天导出或正式评测金标准。

此前曾找到桌面 RTF，抽出的旧设计纯文与上表摘要一致，见第 9 节。2026-11-18 在记录的三个路径均未找到对应原件。需要复核时可另行取得并校验 SHA-256。macOS 可用 `shasum -a 256 <文件路径>`，Linux 可用 `sha256sum <文件路径>`，PowerShell 可用 `Get-FileHash -Algorithm SHA256 <文件路径>`，按实际路径加引号。

### 5.3 开源研究快照：按需重新取得

`research/`中部分源码曾放在 `/private/tmp/mem-you-memory-*` 或原电脑的本地快照目录。这些位置不是可持久依赖；需要复核时按研究文档中官方仓库和固定commit重新取得。无需在新电脑装齐七个Agent或全部记忆框架，不以最新main自动替代旧版本证据。

### 5.4 可选的本地路径映射

本机已有被忽略的 `.local/context.md`，本次仅核对存在性和 Git 忽略规则。新电脑按需新建，只填写非敏感路径和状态。此文件是说明文档，无需执行。

```text
MEM_YOU_ROOT: <本仓库绝对路径>
AGENT_SERVICE_ROOT: <另一个仓库绝对路径；未准备则写缺失>
AGENT_RUNNER_ROOT: <Agent仓库/apps/agent-runner>
AGENT_RUNTIME_CORE_ROOT: <Agent仓库/packages/core>
AGENT_SERVICE_HEAD: <实际git rev-parse HEAD结果>
DEMO_HTML: <HTML路径；可缺失>
LEGACY_DESIGN_MD: <旧设计路径；可缺失>
LEGACY_DESIGN_RTF: <同内容RTF路径；可缺失，提取后校验文本摘要>
MEM0_SOURCE_ROOT: <仅做 Mem0 实验时填固定源码 checkout 路径>
HINDSIGHT_SOURCE_ROOT: <仅做 Hindsight 实验时填固定源码 checkout 路径>
LOCAL_SERVICE_STATE: <尚无实现 / 已建立本地开发环境>
```

这些字段供人工和 Codex 定位，应用无需读取。密码、token、私有连接串和备份留在仓库外或合适的私密目录。若必须放在某个 checkout 内，按该项目手册配置本地忽略，并用 `git check-ignore -v` 核对路径。本仓库会忽略 `.local/`、`.env` 和 `.env.*`（保留 `.env.example`），普通 `runtime.env`、`migration.env`、密码文件或私钥名需要额外核对。

## 6 环境与数据什么时候需要补齐

| 当前任务 | 需要准备什么 | 缺失时可以做什么 |
|---|---|---|
| 继续设计分析 | 本仓库、Git、编辑器/开发助手 | 无需数据库或模型key |
| 从零实现服务D1 | 依据当前合同建立工程，冻结运行时/包管理器/数据库版本；补依赖锁、迁移、无密钥配置样例和启动/测试说明 | 先完成本地确定性合同测试和受控依赖 |
| 现有Agent源码集成 | 定位本机checkout或另拉agent-service，读其自身AGENTS/README及实际manifest，按新版本核对审计 | 缺项目时可开发明确标记的接口夹具；不能宣称真实集成完成 |
| Mem0 独立实验 | [单机手册](handbooks/mem0-self-hosted-deployment.md)固定 Mem0 OSS 2.2.1（`f1791daa`）。准备 Docker + Compose 和 Python 3.10+，复制样例到单独上游 checkout 的部署目录，按手册准备私有配置和持久目录 | 可先只读研究或核对样例。需要远程中间件时另读[生产手册](handbooks/mem0-production-deployment.md) |
| Hindsight 独立实验 | [单机手册](handbooks/hindsight-self-hosted-deployment.md)固定 API-slim 1.2.1（`b92ceb1`）。准备 Docker + Compose、Python 3、curl 及模型资源，复制样例到独立上游 checkout，按手册配置 PostgreSQL 扩展和模型 | 可先只读研究或核对样例。需要远程中间件和 API/worker 分离时另读[生产手册](handbooks/hindsight-production-deployment.md) |
| 聊天补采B | 获授权开发MySQL、Adapter与生命周期控制能力、脱敏样本及任务预算 | 做preview/隔离测试；不能绕过稳定身份/分页/删除前置 |
| 中文效果或容量验收D4 | 版本化数据集/金标准、真实模型及预算、固定硬件和结果报告 | 先设计或运行已具备条件的确定性用例；缺项明确记录 |

本服务设计基线为API/worker、PostgreSQL与可重建检索视图，队列可先用同库任务表。04定义的词法基线是jieba搜索模式与BM25，dense对照是BGE-M3 1024维归一化dense表示；它们是待落地、需固定版本的基线，不是本机已经安装的依赖。运行时与精确工具版本要在首个实现中确定，不应凭交接文档虚构。

当前没有需要从本仓库恢复的真实数据库。实现测试可从 04 的固定场景建立合成或获授权的脱敏 fixture。已有外部部署确实要续用旧数据时，按所用服务的恢复手册交接数据库、持久目录及私密配置。Mem0 还要纳入 SQLite history/messages，运行 Agent 则要按其说明协调数据库、Blob 和解密配置。

以后出现运行数据时，换机交接必须同时补齐数据库版本/扩展与迁移、配置键及安全配置渠道、数据导出/恢复方法、数据摘要、fixture生成方法和实际验证记录。需要延续既有数据时，来源/版本、journal/回执、授权/删除控制日志及恢复门禁必须协调恢复；向量/摘要等派生可按合同重建，但不能只恢复旧主库导致已删除内容复活。

## 7 每次结束时留下什么

只记录实际完成的工作，至少包括：当前分支/提交和未提交修改、变更范围、实现/未实现能力、运行环境与命令、执行的验证和结果、外部数据/模型版本、阻塞项及可接续步骤。命令应来自实际项目文件并区分已运行和仅建议。修改设计时同步相关合同和验收，不另建第二份现行方案。

跨电脑前，把要带走的代码、文档、锁文件、配置样例和可公开fixture提交并推送；仅本地保存不会出现在新电脑。敏感配置、原始文件和运行数据按上面的独立渠道准备。返回原电脑时同样先检查两边分支和未提交修改，再同步。

当前接续入口为04的D1–D4。D1建立基础合同与来源，用假RecordService和稳定operation夹具验证；D2召回与记忆；D3失效与完整接入；D4真实质量与P0容量。用户下一条具体需求决定本次推进哪一段；本说明不自动授权一次实现全部阶段。

## 8 2026-10-28 本机认知核查记录

本次需求：形成完整、准确且可追溯的项目认知，方便后续按需完善设计或开发；暂不启动开发。本节是当前文件与合同的核查摘要，不新增设计或通过结论。

### 8.1 当前仓库与实际交付

| 核对项 | 实际结果 |
|---|---|
| checkout | 当前工作目录为本仓库根目录；远程origin为 `https://github.com/zhgqwx-del/mem-you-service.git` |
| 分支与提交 | `main`；HEAD与本地 `origin/main` 同为 `1e0f663c9ba7d5dc24639782de5032298906a3c0`；最近两次提交为交接文件和V1.2设计/调研基线 |
| 同步边界 | 上述认知核查阶段未联网fetch/pull，不能据当时本地origin引用断言远端没有新提交；后续提交/推送按用户授权执行并核对实际结果 |
| 开始时工作区 | 干净，无未跟踪文件；不存在 `.local/context.md` |
| 文件实况 | Git管理25个文件：24个Markdown及 `.gitignore`；仓库工作文件仅根入口、docs和research，没有服务源码、manifest/锁文件、配置样例、Compose、迁移、运行脚本或测试/报告文件 |
| 实现及验收 | 仍为设计V1.2修订1，服务尚未实现；没有可恢复的本服务数据库或现成评测数据包，没有已执行的合同/集成/中文效果/容量/恢复验收 |
| 本轮变更 | 仅更新本文的历史时点说明及本节认知/验证/未完项；未启动工程、安装依赖或更改业务/API合同 |
| Git交付状态 | 用户后续已授权提交并推送本文；上述HEAD为核查起点，交付提交以包含本记录的Git历史为准，远端可拉取状态以实际推送结果为准 |

### 8.2 已恢复的认知与查证地图

已核读根规则、完整交接Prompt、两级入口、00–07分册及research八份；两份废止方案仅作历史背景和迁移对照。后续以相应合同细节为准，下面只记录容易影响判断的关系。

| 主题 | 当前认知 | 查证入口 |
|---|---|---|
| 产品目标 | 新短记录到来时，用有帮助的历史改善回应、工具参数或澄清，并允许不用历史、避免重复打扰；显式历史QA分数不能单独证明收益 | [整体入口](spec-v1/README.md)、[论文与评测研究](../research/papers-frontier-notes.md) |
| 职责 | 产品/Agent持有原输入和执行journal；RecordService管正式条目、产品时间线及精确统计；MemoryService管获授权镜像、记忆证据、召回及失效。一次输入、多项事件、多张卡有不同身份 | [00职责与不变量](spec-v1/00-boundaries-and-invariants.md)、[03调用时序](spec-v1/03-agent-sequences-and-recovery.md) |
| 身份与权威 | tenant/owner为授权空间，about entity为陈述对象；来源/group、正式条目、memory及其版本分开。user_reported、external_committed、agent_inferred依可信通道区分；确认、置信度、时间和语气另保留 | [01数据模型§2–5](spec-v1/01-data-model.md) |
| 写入与更正 | 用户输入/Agent笔记可sync+CAS；正式镜像统一注册ordered_import，202仅接收，连续应用才有applied。实时与补采复用origin及planned source/group；不以latest CAS、相似文本或新ID覆盖/去重。更正同时限制关联原输入的旧断言 | [02公共合同与来源§2–3](spec-v1/02-api-contract.md)、[06身份规则§3](spec-v1/06-history-ingestion-and-repair.md) |
| 记忆与人工保护 | 每条陈述保留精确版本支持及来源闭包；实际语义支持均required。显式remember/revise与自动派生共用coarse slot及schema通配guard，人工保护不免除源失效。首版同源同类多事件可保守给复合陈述或gap，正式业务事件仍各自保存 | 01§5/§7.3、06§7；[修订取舍](spec-v1/07-v1.2-review.md) |
| 召回 | owner授权范围内近期/中文词法/dense/实体与类型字段融合，允许空包；词法实验基线为jieba搜索模式+BM25，dense为BGE-M3 1024维归一化表示，具体revision待冻结。前台不增加LLM规划或reflect。empty、degraded、未追上与失败分开 | [04检索与降级§1](spec-v1/04-evaluation-and-acceptance.md) |
| 入模与一致性 | 每turn持久一次context决策；已确认且不依赖历史的路径可skip。当前输入不冒充历史。所有full正文读取，包括补查/分页结果，共用context/read_result依赖包；新step、依赖历史的工具执行、交付前在线validate全部仍在用的包，租约/通知不能替代 | 02§2.6/§6/§12、03§2–3 |
| 授权与隐私 | 首发整源授权；混合主体/领域原文权限不足且无安全投影时拒返。非破坏使用策略与erase分开；Memory erase不自动删业务台账。本地不可查询、物理清理、消费者清理分别回执；无bundle/离线full宿主也可能有清理责任 | 00§6–8、02§10–14 |
| 故障与恢复 | product commit、Outbox、Memory失效与consumer清理是跨系统流程。action fence逐项关闭，未知提交/付费结果先核对。erase/撤权先独立故障域ledger再本地gate；旧库恢复须先追平当前控制日志、授权、流及消费者门禁，不能让删除回退 | 03§3.3/§5–6、04§8 |
| 历史依据 | Demo用于需求溯源且含mock；Agent/框架/论文研究提供带日期和版本的机制依据，不代表本服务已具备能力。自有来源模型与统一合同为基线，Hindsight/Mem0为可选效果对照，第三方框架不是首发前置 | [Demo审计](../research/demo-product-audit.md)、[框架研究](../research/memory-frameworks-notes.md)、[定向研究](../research/targeted-gaps-notes.md) |

首发与阶段不能混同：

- **A首发**：HTTP核心及一个点滴full_lifecycle适配器，含可靠输入journal、接入后稳定origin/来源计划、同身份重送、基础派生/人工保护、有序业务镜像、更正、持续原聊天删除/撤权、消费者清理及旧备份恢复门禁；history关闭不豁免生命周期。
- **B可选**：仅已登记、有可信source plan的接入后会话，有界手工MySQL catch_up/backfill及可选的已有source修复。源当前性、完整分页、持续删除、预算、取消和恢复缺任一前置时，仅preview/隔离测试。
- **C后置**：接入前历史bootstrap、自动发现/巡检、context主动repair、重抽/巩固等；search/facts、MCP、更多适配器、自动摘要、图、精细投影、在线双代索引及P1也分别验收。完整API目录不等于首发清单。
- **D1–D4是A的交付顺序**：基础合同/来源 → 召回与记忆 → 失效与完整接入 → 真实质量、P0和恢复验收。D1或服务夹具通过都不等于A完成，未完成D3不能上线个人记忆。精确出口见04§9–10。

### 8.3 本机外部材料与影响

| 材料 | 本次核对 | 影响与边界 |
|---|---|---|
| agent-service | 原路径缺失，相邻 `../agent-service` 存在；HEAD为固定审计commit `5d38b2cd6307aab9c8dec2c475b1bebf886d8283`，该commit对象存在 | 已有限复核同版本源码，能补强接入边界认知；未执行集成或运行环境验证 |
| Agent工作区 | `AGENTS.md`、`README.md`、`docs/PROGRESS.md`、`docs/operations/chat-h5.md`四份文档有已有未提交修改；已保留 | 不能沿用原机“工作区干净”结论；文档中的本机运行/验收陈述未独立复核，也不构成本项目执行授权 |
| 原始demo与旧05设计 | 第5.2节两个原路径均缺失，未提供其他映射 | 可依仓库内审计与历史说明继续设计分析；本轮不能重验HTML交互、原文件完整性或SHA-256 |
| 研究源码快照/在线资料 | 本轮未重新取得或联网核验 | 继承有日期/版本的静态依据；具体选型时再复核固定版本。部分研究仅核在线文档（如LangGraph），不能一概称固定源码审计 |
| 数据、模型及预算 | 本仓库无运行数据、数据集、模型制品或实际预算配置；外部Agent私有环境未检查 | 不影响本次认知恢复；真实集成、效果、费用、容量及恢复验证尚未具备本轮证据 |

Agent源码有限复核范围为其固定commit的 `packages/core/src/hooks/{middleware,lifecycle-types}.ts`、`packages/core/src/session/host.ts`、`examples/record-assistant/reference.ts`：memory-injection仍只拼静态prefix/append；model middleware限制messages不变；reference声明为单进程synthetic fixture并在turn外读取业务记录。它们不等于动态MemoryAdapter、持久journal或完整生命周期接入。未重审整个Agent，也未读取其私有运行证据、配置或真实密钥。

### 8.4 实际执行的核查与结果

以下为本轮实际使用的只读命令入口；两个仓库均未reset、切分支、安装、启动或运行模型。

```sh
pwd
git status --short --branch
git rev-parse --show-toplevel HEAD origin/main
git log -5 --oneline --decorate
git ls-files --stage
rg --files -g '!node_modules' -g '!.git' -g '!dist' -g '!build' -g '!package-lock.json' -g '!pnpm-lock.yaml'
git -C ../agent-service status --short --branch
git -C ../agent-service rev-parse --show-toplevel HEAD
git -C ../agent-service cat-file -t 5d38b2cd6307aab9c8dec2c475b1bebf886d8283
git diff --check
```

另以临时内联Python 3标准库程序完成文件清点、Markdown文件链接目标检查、JSON解析及context示例hash核对；没有新增项目脚本或伪造服务测试命令。

| 验证 | 实际结果及范围 |
|---|---|
| 文件与实现清点 | 25个受管理文件均已定位；仓库可见工作文件未发现源码/依赖/迁移/数据/运行报告 |
| 相对文件链接 | 修改前24份Markdown中116个相对文件链接目标全部存在；修改后128个目标全部存在。此检查不验证标题锚点、外网可达性或技术内容正确性 |
| 原机绝对链接 | 49处绝对路径引用的原路径均不存在；属于已知来源定位线索，保留历史路径。Agent按本机映射及固定commit复核上述有限范围，不能把其余引用一概算作已重验 |
| 规格JSON | spec-v1的9份Markdown中共34个JSON代码块，全部可解析；均位于02 |
| context字节示例 | canonical_injection可解析，根键恰为purpose/items/gaps，三字段与响应同名字段一致；确切UTF-8字节SHA-256与bundle_hash一致 |
| 修改差异 | 提交前`git diff --check`通过；本轮本仓库改动仅本文，外部Agent四份原有文档修改保留 |
| 未执行 | JSON Schema/HTTP合同测试、数据库/真实Agent集成、模型或识别效果、付费调用、压测、备份恢复/擦除演练均未执行。文档检查不替代这些验收 |

### 8.5 未完项与下次接续

本次认知恢复已完成，未发现必须现在变更合同才能继续的阻断项；这不等于穷尽设计缺陷或证明方案运行可行。后续由具体需求决定范围：

1. **可以直接继续的分析**：按00–04及06适用条款复核特定产品场景、接口/状态机、接入或验收闭环；追溯取舍读05/07和对应研究。无需先恢复全部外部项目。
2. **首次开发时再冻结的工程选择**：首发能力manifest、运行时/包管理器/数据库与扩展版本、DDL/JSON Schema、检索模型revision及词典/tokenizer摘要、独立control ledger载体与确认策略、配置和实际资源。公共语义已定义，不把这些机械化或工程交付误列为全部业务合同待定。
3. **真实接入待交付**：Agent的动态MemoryAdapter、可靠journal/回执恢复、原生来源计划、生命周期Outbox/ACK、持久pending fence和消费者清理；RecordService及产品工具按独立职责对接。相邻Agent存在不代表这些已完成。
4. **真实验收待建立**：版本化合成/授权脱敏fixture、100个owner时间线与至少600测试turn目标、封存金标准、固定reader/embedding/硬件与具名预算；P0的12万来源/5读2写RPS、质量门槛及RPO/RTO都是未实测目标，P1另行扩展。
5. **按需补外部证据**：需要重验原型/旧设计时补原文件并校验摘要；需要选型时取得对应固定源码。它们缺失不阻塞当前仓库内的设计分析，不能据此宣称原材料或运行结果已复核。

本次停在文档认知与交接更新。下一次仍先检查实际HEAD、工作区和文件，再按用户明确的设计或开发需求推进。

## 9 2026-10-28 分层澄清与旧设计整体复核

用户本轮先要求分析并按需补清MemoryService分层，再要求整体查看桌面《记忆层设计》、按需参考。范围为设计文档；未启动服务开发。

### 9.1 核查起点与原文证据

- 起点为 `main` / HEAD `b093074ccebf6d50bd3d7f0dd0a84d1431ec7a76`，当时本地 `origin/main`相同、工作区干净；本轮未fetch/pull，不声明远端当前状态。
- 已找到 `/Users/zhangguoqiang/Desktop/记忆层设计.rtf`（89822字节），SHA-256为 `54a3e16cb1754740b1ef5b8a515948cb67b98fbc9980db7dedaff7526a346538`。以textutil转换临时纯文后完整核读680行、43951字节，文本SHA-256为 `cf19f654ee744faf2924161659a9ddddb1ab95f331a7e21c972012ce0b66963f`，与第5.2节旧05设计一致；这更新了第8节当时“旧设计原件未复核”的状态。
- 原RTF未修改或复制进Git；临时文本不是持久依赖。可用 `textutil -convert txt -output <临时文本路径> <RTF路径>` 转换，再执行 `shasum -a 256 <临时文本路径>` 核对。旧稿价格、配额、模型效果、论文分数和微基准未联网核验或复测，没有取得旧会话运行证据。
- 仅定位用户指定的桌面文件，未读取真实密钥、运行数据或外部Agent私有环境。demo原件仍缺，其他开源快照本轮未重新取得。

### 9.2 实际设计增量

| 文档 | 本轮变更 |
|---|---|
| spec-v1/00 | 新增§4.1–4.4：L0来源、L1记忆、L2检索、L3受控交付；原文可直接召回/取证，摘要与小型画像同属受证据约束的内容；横向授权/失效与宿主epoch边界 |
| spec-v1/README、docs/README | 补入口与状态说明，指向唯一分层定义 |
| spec-v1/01 | §3对象映射、§9.3检索通道/融合/筛选/交付与阶段耗时诊断，不新增公共debug或正文日志 |
| spec-v1/03 | 明确画像不规定进入不可变system前缀，宿主contextEpoch不替代Memory版本、bundle校验与清理 |
| spec-v1/04 | §5.1复用既有验收映射；新增G13少历史场景；§6.3通道消融、时间错误与富化收益诊断；补实际速率限额、排队与积压归因 |
| research/completeness-audit | 新增§5记录原文来源、已吸收内容、有限补充和不沿用的旧假设；§1–4继续标明历史快照 |

分层澄清不改变V1.2修订1的公共API/schema、检索模型/维度与参数、A/B/C范围、数值发布门槛或D1–D4顺序。正式统计仍归产品，自动episode摘要和历史自动化仍按能力后置；未照搬旧情绪/声学量表、周期画像、256维blob或固定记录条数门槛。

### 9.3 实际验证与接续

- 实际执行 `git status --short --branch`、`git rev-parse HEAD`、`git diff --stat`、`git diff --check`；使用textutil转换及SHA-256核对原设计，以临时Python 3程序检查仓库内相对文件/标题链接、JSON解析与canonical_injection摘要。
- 静态核查通过：24份Markdown中137个仓库内相对文件链接及6个标题锚点有效；34个JSON示例均可解析且与本轮起点逐字相同，context示例的UTF-8 hash及内容一致。既有16条B不变量、34条C/A及15条H验收主矩阵行未修改，分层映射复用其ID，另新增G13；02/06全文、01 schema注册表与04检索基线保持不变。内部Mermaid图未做可视渲染验收。
- 两轮只读交叉审查已核对分层/能力范围及验收关系，并修正“摘要支持typed值”的反向表述为“摘要依赖已失效依据”；逻辑失效的本地保证起点明确为本服务applied。
- 服务仍无实现；未执行HTTP/JSON Schema测试、数据库/真实Agent集成、真实模型、消融实验、中文效果、容量或恢复演练。新增诊断与用例是待执行要求，不是通过报告。
- 本节设计复核结束时8份已有文档有修改，尚未提交、推送；后续路径补充见第10节。此前提交推送授权已用于 `b093074` 的认知交接包，本轮尚无新的提交/推送操作。

下一步由用户决定具体设计问题或开发切片。首次实现仍需冻结工程版本、schema/迁移、release manifest与控制日志载体，交付动态Adapter、产品工具及相应夹具/验收；本轮没有扩大这些实现授权。

## 10 2026-10-28 Agent Runtime本机路径确认

用户明确本机通用Agent/Agent Runtime参考为`codex-workspace/agent-service`中的agent-runner。本次重新只读核对后，将其作为当前机器映射；原机绝对路径继续保留为历史审计线索。

| 定位项 | 本机实际位置/状态 |
|---|---|
| Agent仓库根 | `/Users/zhangguoqiang/ai-workspace/codex-workspace/agent-service` |
| 运行宿主 | `apps/agent-runner`；`src/main.ts`的startRunner装配SessionHost、存储、provider、工具、引擎及HTTP服务 |
| 运行内核 | `packages/core`；会话、turn、模型/工具循环主要由`src/session/host.ts`等承载 |
| 固定版本 | HEAD为`5d38b2cd6307aab9c8dec2c475b1bebf886d8283`，与既有审计一致 |
| 已有工作区修改 | 仍为`AGENTS.md`、`README.md`、`docs/PROGRESS.md`、`docs/operations/chat-h5.md`四份文档；未修改外部仓库 |
| 本地保存 | 已建立`.local/context.md`，含仓库/runner/core、RTF及缺失demo等非敏感映射；`.gitignore`的`.local/`规则覆盖该文件，不随Git迁移 |

“通用记录型Agent”是应用角色，使用上述宿主和内核处理记录理解、工具及记忆编排；路径确认不表示MemoryAdapter、业务工具或点滴full_lifecycle接入已实现。当前入口查阅指向本机映射，历史快照不批量改写旧路径或旧行号。

同步调整完整衔接Prompt为优先读取本机映射，并在03§2.2补宿主/内核定位。实际核对了外仓HEAD、工作区和入口符号；本地映射忽略规则、所指目录/文件和文档差异静态检查通过，未启动或测试外部服务。本节路径确认结束时9份受管理文档修改及被忽略的本地映射尚未提交；后续资料补核见第11节，服务实现状态不变。

## 11 2026-10-28 上下文、Hy-Memory与锚点路线补核

本轮用户提供Context Rot、前史敏感性、Hy-Memory系列、Mem0/Letta/Zep/Graphiti/MemOS及GRPO/Agentic RL资料，授权进一步核对并按需完善设计。开始时main/HEAD仍为`b093074ccebf6d50bd3d7f0dd0a84d1431ec7a76`，已有第9–10节的9份未提交文档修改；本轮继承这些修改，没有reset、覆盖或启动开发。

### 11.1 一手证据与限定

- Chroma官方报告是2025-07-14，作者为Kelly Hong、Anton Troynikov、Jeff Huber；`2506.00069` v1为2025-05-29。受控上下文实验不提供本服务通用安全token阈值，极值下降也不能当百分点或产品故障率。
- Hy-Memory固定仓库为`988667cd876fb80bee6d618482f78a2fe426402c`、SDK 2.0.8；模型卡revision为`64a460a94d5498b7316fb02395c72d01c47a7347`。有限核对固定源码/指南及论文；CMB读相关章节并渲染首页，未验证数据包完整发布。论文一有Findings of EMNLP 2026正式条目，CMB仅核得官方自述投ICLR2027；SDK已有request_id/结果查询和快照，不能写成完全无幂等/恢复，也不能直接等同本项目完整生命周期合同。
- 四条路线重新核对commit：Mem0 `26cdefb46600c0fa5953c4b5ee5003c125539fc4`；Graphiti `72b5c59c06607e09ea855be61b6ff5a3446fc951`；Letta Code `85851b8a8cfd8efdbb6130aec555cb6e3c1e7c08`；MemOS `adcb9f270c982f2b9ff8db9714792829d3bd6ab8`。Letta提交UTC为10-29、LA为10-28；未改写旧快照。论文、OSS、托管能力分别记录，Zep旧94.8/93.4比较含跨论文引用条件，不外推本项目。
- GRPO核对DeepSeekMath、官方TRL及交互轨迹资料，不将“省掉critic”理解为训练无成本或必然稳定。用户两个中文文章标题无链接/原文，尚不能唯一定位；不声称已读。Zep根站URL经浏览工具不可达，已用官方help、仓库与原始论文完成相关边界核对。
- 浏览与固定源码读取仅为研究。外部模型权重未下载，未安装SDK/框架、登录托管服务、收集真实用户训练轨迹、调用模型或复现benchmark。临时下载不构成持久依赖；正式原文链接、版本与局限分别保存在三份research笔记中。

### 11.2 实际吸收与未扩大范围

1. 00§4.5明确可靠写入/失效控制与后台派生的分工，writer只提候选，reader/retriever分开；高级认知归纳不新增服务层号，派生压缩不损坏来源完整性。
2. 01§5.3补更正、真实状态变化、独立事件的轨迹语义，不新增链表API、强制图或任意旧版本回溯。
3. 04新增G14/G15及§6.4：干扰/长度/位置、总上下文与Memory预算区分、历史污染/失效、oracle诊断组和固定reader的writer专项对照；选固定代表变体，不引入全排列矩阵或新的分数门槛。
4. research/papers-frontier-notes§11、targeted-gaps-notes§6、memory-frameworks-notes§7保存一手核对；根README与docs索引同步入口。

公共API/schema、BGE-M3/BM25/RRF基线、预算上限、数值发布目标、A/B/C及D1–D4保持不变。未新增Hy-Memory依赖、全量金字塔、自动心理/跨域意图推断、主动提醒或RL训练；候选对照由后续明确需求及预算决定。

### 11.3 验证、状态与接续

实际执行 `git status --short --branch`、`git rev-parse HEAD`、`git diff --stat`、`git diff --check`及临时Python 3静态程序。结果：24份Markdown中143个相对文件链接、12个标题锚点及围栏检查通过；34个JSON示例与起点逐字相同且可解析，context内容/hash一致。既有16条B不变量、34条C/A及15条H主矩阵、02/06全文、01 schema注册表及04检索基线保持不变；G13/G14/G15已定义但未执行。`.local/context.md`仍被忽略。三路只读审查后补明Zep比较模型、用户显式计划与推断意图区别、旧revision读取限制；未生成运行通过报告。

当前仍只有文档。真实中文效果、writer消融、上下文曲线、费用/容量、故障及恢复均未执行；13份受管理文档累计修改及被忽略的`.local/context.md`仍在本地，未提交/推送。后续实际实现需先冻结工程、模型/词典/策略与数据manifest，建立受控夹具并按D1–D4交付；不能把此次研究或论文分数当成生产验收。

## 12 2026-10-28整体补审与V1.2修订2

本轮需求是再次整体review方案，按需补充完善，继续不启动开发。开始时checkout为main，HEAD及本地origin/main为`b093074ccebf6d50bd3d7f0dd0a84d1431ec7a76`，已有第9–11节13份文档修改；继承并保留，未reset。第11节“API未变、02/06全文未变”是本轮前的历史核查结果，不能用于描述修订2。

### 12.1 结论与实际修订

整体边界、L0–L3逻辑分层和A/B/C、D1–D4切片可继续作为实施基线；尚不具备上线或效果结论。主审与三路只读复核发现反例后，已直接修订00–04及06，决策归纳见07§5–6：

1. 必要约束独立完整核验，不受6项一般偏好/160普通候选cap裁掉；超token/item/字节限返回422，不可核验503/504，不借safe partial漏约束。
2. 已擦除镜像的合法后续有序事件以policy_suppressed安全消费，applied回执增加import_outcome；不物化正文/新修订，但仍执行旧raw主张失效及blocked origin门禁，推进连续水位且不阻无关流。原操作结果重放不换latest。
3. 控制面grant允许显式枚举最多32域，单对象及显式查询filter仍8；省略过滤不截前8，owner操作须全目标授权。窄域/窄主体首读前核完整标签证明，未知正文只向owner_space且当前全域授权者交付或拒返。
4. 产品本地业务/event/seq/Outbox须原子或等价可恢复，回滚不留无法解释的序号孔洞；跨系统仍为saga。
5. facts实际排序键按time_basis；date有效期须唯一可靠来源时区，否则要求带偏移timestamp；valid_at仅筛当前可用头，不回放被替代旧修订。heartbeat失租/断档须discard并reset；大范围resolved_targets保留有界selector，不截断实际执行。
6. P0/P1区分90%/5%/5%池流量与实际冷首读，另做100次缓存冷启动阶段；模型、RRF、预算及SLO数值不变。04§5.2将修订反例纳入既有C/A及D阶段；主矩阵未增另一套编号。

本轮累计16份受管理文档修改，包括原13份及02、06、07；AGENTS.md与外部Agent仓库未改，不新增运行依赖、接口端点或首发功能。入口和完整衔接Prompt同步修订2。正文细则以分册为准，此处不是第二份合同。

### 12.2 实际验证与Git状态

实际执行`git status --short`、`git rev-parse HEAD`、`git diff --stat`、`git diff --numstat`、`git diff --check`、`git check-ignore -v .local/context.md`及临时Python 3静态程序，结果：

- 仓库24份Markdown的144个相对文件链接、13个标题锚点、围栏检查通过；49个历史绝对路径链接按交接约定不当作本机有效路径验收。
- 全仓35个JSON围栏可解析；本次相对起点仅heartbeat.required_action改为discard_all_bundles_and_reset，其余示例逐字不变，canonical_injection与SHA-256及顶层purpose/items/gaps相同。第11节的34个计数有遗漏，本轮按全仓统计更正为35。
- 16条B、34条C/A及15条H主矩阵ID保持一致；公共schema注册表、04§1.1模型/索引规则、RRF及预算数值未变。P0 20×5、P1 1×100均为100个计划冷启动样本，只核算了计划，未执行压测。
- 当前合同入口及00–04/06版本头均为修订2；`.local/context.md`仍被忽略。外部Agent HEAD仍为`5d38b2cd6307aab9c8dec2c475b1bebf886d8283`，仍只有原4份文档修改，本轮未改外仓。
- 第一轮基线对照脚本因`git ls-files`默认转义中文路径而未跑完；改用`git ls-files -z`后完整重跑通过。没有将失败程序的局部检查当作完整通过。

当前仍无服务源码、依赖清单、迁移、自动化测试或运行报告；C/A/H与04§5.2、真实模型/效果、性能和恢复均未执行。本节随累计16份文档变更形成交付快照，沿用用户此前允许提交和推送的授权；包含本节的Git提交是追溯入口，实际提交及远端同步结果需以Git命令核对，不在文件里硬编码包含自身的commit。

### 12.3 未完项与后续入口

- 按D1先冻结工程/数据库/依赖、ledger故障域及读侧核验、产品工具与Outbox映射、paid invocation/重试映射、能力和评测manifest；然后才进入实现。本次无代码开发。
- D3失效/full消费者和D4真实中文效果、P0/费用及恢复报告全部待执行；D1/D2完成不代表可上线。高级摘要、接入前历史bootstrap、自动巡检/巩固、图或RL继续按明确需求后置。
- demo HTML仍缺，无法重放原界面；两个中文RL文章无原文/链接，无法唯一核验。已定位RTF和固定Agent版本足够支持本轮合同审查，缺失材料不阻塞已完成部分。路径采用`.local/context.md`，其余固定来源及限定见第9–11节。

## 13 2026-10-30 概念说明与端到端时序阅读补充

本轮需求是将聊天中的概念解释和常见场景写入、读取、更新时序补入现行文档，不开发代码。起点为main／`e560a91457d7fa35beb99aa2e1c5d1e98afa3b00`，工作区干净；未fetch/pull，不据本地origin断言远端当前状态。

### 13.1 完成范围与实现状态

- [00§2.1–2.3及§3.2](spec-v1/00-boundaries-and-invariants.md#21-组件位置与部署含义)：BFF、组件位置与部署、RecordService Outbox、source_group/source/memory、picker、两路来源镜像，以及“外部承担”和demo证据边界。
- [03§4](spec-v1/03-agent-sequences-and-recovery.md#4-代表调用时序)：增加场景导航、接口职责和共同门禁说明；§4.7以通用回复偏好、§4.8以饮水记录分别串联写入、后续读取和更新。每案例拆成三个连续小图，沿用同一来源/记录身份，包含补查依赖、有序事件、旧证据失效、清理和pending分支。保留原§4.1–4.6及两张既有时序图。
- [整体入口](spec-v1/README.md)与[文档状态索引](README.md)增加阅读指引；[04§5.3](spec-v1/04-evaluation-and-acceptance.md#53-常见场景时序的验收映射)只将图中场景对应到既有用例，不改固定金标准或另加验收编号。
- 继续采用V1.2修订2；没有改API、schema、数值限额、A/B/C范围或恢复保证。仍无服务源码、依赖清单、迁移、自动化测试及运行报告，未修改外部Agent项目、安装依赖或调用真实模型。原HTML未重新核对，demo说明依据已保存审计。

### 13.2 实际验证与交付状态

实际执行`git status --short --branch`、`git rev-parse HEAD`、`git log -3 --oneline`、`git diff --stat`、`git diff --numstat`、`git diff --check`，以及临时Python 3标准库检查和本机Mermaid解析：

- 24份Markdown的164个相对链接、21个标题锚点及围栏检查通过；49处历史原机绝对路径按既有约定不当作本机有效链接。35个JSON示例可解析且与HEAD逐字相同，含原context内容/hash示例。
- 01、02、06全文未改；16条B、34条C/A、15条H主矩阵逐行未改，00/03的既有Mermaid代码块保持。只有说明、导航、示例图及既有验收映射增加。
- 本地Obsidian内置Mermaid 11.13.0只读提取到临时目录，用`node /private/tmp/mem-you-mermaid-kk_vm19i/parse-markdown.cjs docs/spec-v1/03-agent-sequences-and-recovery.md`实际解析03全部8张时序图（2张既有、6张新增阶段图），均通过。该脚本和解析器为本机临时验证材料，不是仓库交付依赖；本次未执行视觉渲染，不据此宣称全仓Mermaid已验证。
- 主审及独立只读复核后，补齐目标核对工具前的bundle校验，并将过长的完整图拆成连续阶段；未执行服务合同/集成测试、模型效果、压测或恢复演练，文档检查不代替运行验收。

首次阅读补充结束时，累计6份文档修改仅在本地，尚未提交或推送。用户随后明确授权检查后提交并推送；提交前独立只读审查未发现阻止提交的问题，链接/锚点、JSON、既有矩阵及8张时序图语法复核均通过，并执行`git fetch origin main`核对远端进度。本节随这6份文档形成交付提交，实际提交及远端同步结果以Git命令核对，不在文件内硬编码包含自身的commit。本轮未新增可运行服务或演示实例。

### 13.3 未完项与接续

此次阅读补充已完成。若继续完善文档，先核对实际HEAD及工作区，再按具体问题定位00–04/06；若用户后续要求开发，仍从04的D1工程与基础合同开始，D3完整生命周期、D4中文效果/P0/恢复验收均待执行。新的图示不构成自动启动实现、历史扫描或真实付费调用的授权。

## 14 2026-11-02 agent-service宿主接入评估与设计细化

本轮用户指定本机agent-service作为通用记录Agent运行时，要求评估完善逻辑架构、依赖和流程的价值与必要性。范围为源码只读核查及本仓设计调整；未启动服务开发。

### 14.1 基线、证据及完成范围

- 本仓起点为干净`main / b1b4d35`；外仓为`/Users/zhangguoqiang/ai-workspace/codex-workspace/agent-service`，干净`main / ca24972f6094bbf48658e60113d19112290e2544`。未fetch/pull，不据本地origin引用断言远端状态。
- 已核外仓AGENTS、README、PROGRESS当前/相关末节、架构及业务任务/上下文设计，并定向查SessionHost、context、hooks、engine接口、runner装配/读取、记录助手参考、原生item、MySQL分页及生命周期dispatcher。相对旧`5d38b2c`的增量仅9份文档，源码没有因此新增Memory能力。未访问.env、私有配置或.local-run验收原件，未修改外仓。
- 00新增§4.6具体架构图及业务/来源/使用三类链路；03§2.2明确MemoryAdapter与Host通用门禁分工、历史/水合/摘要前失效、递归依赖与交付/重放；§3.1补产品operation/Runtime身份、创建unknown及回执语义。
- 06§6.1补原始content/原生身份、受保护导出与独立源控制ACK；04§5.4/§9把实际宿主缺口映射到既有验收及D阶段；07§7记录必要性和取舍，两级入口及衔接Prompt同步。三路独立只读审查后修正源码时序、原生ID持久就绪条件、picker保存与后续反馈的阶段边界及迁移文件路径。
- 继续采用V1.2修订2；01/02、公共schema/JSON、检索基线和SLO、B/C/A/H主矩阵及A/B/C范围不变。只细化宿主/消费者责任，不声明Runtime规划协议已交付，也不把B扫描、子任务、长期workflow或完整M3/M4/P2列为A新前置。

### 14.2 实际验证与Git状态

实际执行两仓`git status --short --branch`、`git rev-parse HEAD`、`git log`及外仓固定commit间`git diff --stat`，本仓`git diff --stat/--numstat/--check`；另以临时Python标准库脚本检查受管理Markdown、链接/锚点、JSON、主矩阵及旧图保留。结果如下：

- 24份Markdown的176个仓库内相对链接、32个标题锚点及围栏检查通过；46处历史绝对路径引用按交接约定排除。35个JSON示例与HEAD逐字相同且均可解析；01/02全文未改，16条B、22条C、12条A及15条H主矩阵逐行保持，既有Mermaid代码块保留。
- 本机Obsidian附带Mermaid 11.13.0的临时VM解析器先通过03的8张时序图，解析flowchart时因缺少DOMPurify DOM环境失败（addHook/sanitize），没有当作图语法通过。改用临时独立、禁止网络请求的Playwright/Chrome页面后，00、03和整体README的全部12张图解析通过；新增00§4.6架构图实际渲染并查看，缩短重叠标签后复核。首次沙箱内Chrome启动SIGABRT；经自动审查允许的临时浏览器执行后完成，没有访问现有浏览器profile或项目服务。
- 实际命令入口为`python3 /private/tmp/mem-you-runtime-static-check.py`及`node /private/tmp/mem-you-runtime-browser-qa.cjs docs/spec-v1/00-boundaries-and-invariants.md docs/spec-v1/03-agent-sequences-and-recovery.md docs/spec-v1/README.md`。临时脚本、Mermaid和架构PNG仅是本机静态验证材料，不是服务依赖或跨电脑交付物。
- 收口时本仓9份受管理Markdown有修改，尚未提交/推送；外仓HEAD仍为上述ca24972f且工作区干净。MemoryService仍无源码/依赖/迁移/运行报告；未执行HTTP合同、数据库、真实Agent集成、模型/费用、性能或恢复验收。图文核查不代替这些验收。

### 14.3 未完项与接续

1. 后续若授权开发，D1先冻结工程/迁移、产品持久journal与主体/权限映射、Host通用来源/依赖接口及runner装配边界。MemoryService仍无源码、依赖清单、迁移或运行报告，不虚构启动命令。
2. D2需要动态证据及实际使用校验；无模型picker需Host可信非模型输入接收/确定性执行接入，不能用普通turn或stream=false替代。原生item持久就绪前可靠排队，正式记录/记忆/分析分别恢复。
3. D3完成历史/工具/assistant/压缩及交付重放副本的失效闭包、持续源控制和反向consumer清理及各自ACK；外仓现有静态memory、工具observer、SSE和dispatcher complete均不能代替这些能力。
4. session创建unknown当前保留pending并停止自动重建；精确自动恢复仍需Runtime创建收据/只读核对的后续协议。B完整来源导出、子任务依赖按启用范围另验；真实质量、费用/P0及恢复报告仍待D4。

本次不修改/启动外部运行时、不新增真实模型调用或生产配置，不提交或推送。下一轮先核对实际工作区，再按明确需求推进。

## 15 2026-11-02 人工阅读与会议分享导航

用户询问新手快速阅读入口及会议介绍应展示哪些文档。继承第14节的9份未提交修改，本轮只补阅读导航：在spec-v1/README新增§0，列出约20–30分钟阅读路线、15分钟会议选段、案例替换及背景/协作资料用途；根README与docs/README增加直达入口。不另建第二份方案或演示稿，不改业务/API合同、模型、指标、图或验收用例。

导航经独立只读复核，建议阅读时间合计26分钟、会议合计15分钟，章节/案例及A/B/C边界准确。实际执行`python3 /private/tmp/mem-you-runtime-static-check.py`、`git diff --check`、`git diff --stat`及标题定位：24份Markdown中190个相对链接、43个标题锚点及围栏检查通过；35个JSON示例、01/02全文、B/C/A/H主矩阵和既有Mermaid与HEAD保持一致。此次没有新图，未重复运行浏览器渲染或任何服务/模型测试。

累计10份受管理Markdown修改仍未提交/推送；服务实现与后续接入未完项保持第14节。后续人工阅读直接从spec-v1/README§0开始，开发仍以相关合同及D1–D4为准。

## 16 2026-11-02 全部文档复核与Git交付

用户随后明确授权检查第14–15节累计10份文档修改，无问题后提交并推送。第14–15节的“未提交/不推送”为当时快照，后继交付以本节和实际Git历史为准。本轮没有扩大到服务实现或外部项目修改。

- 主审及三路独立只读复核覆盖全部diff：架构/Host流程、来源控制与验收映射、入口/阅读导航及交接状态，未发现阻止提交的问题。固定源码证据仍为agent-service的ca24972f；不将其后续未提交设计吸收进本次方案。
- 重新执行`python3 /private/tmp/mem-you-runtime-static-check.py`及`git diff --check`：24份Markdown的190个相对链接、43个标题锚点、围栏通过；35个JSON示例与HEAD相同，01/02、16条B/22条C/12条A/15条H主矩阵及旧图保持。架构与时序图的解析/渲染证据见第14节，本轮未修改图。没有运行服务、真实模型或集成验收。
- 实际执行`git fetch origin main`及`git rev-list --left-right --count HEAD...origin/main`，提交前本仓HEAD与origin/main均为b1b4d35、分叉计数0/0；随后按本次授权提交这10份Markdown并正常推送，不强推。包含本节的提交由Git历史定位，远端同步结果以实际命令核对，不在文件中硬编码自身commit。
- 外仓本次复核时HEAD仍为ca24972f，但工作区已由其他工作产生5份已跟踪文档修改及新增`docs/design/11-source-context-invalidation.md`；不是第14节起点的干净状态。本轮未读取/吸收这些新设计，也未修改、提交或推送外仓。

交付内容仍仅为设计与阅读指引；实现/真实验收未完项保持第14.3节。后续从spec-v1/README§0人工阅读，开发按现行合同和D1–D4继续。

## 17 2026-11-08 Anthropic Agent Memory调研评估

用户要求阅读Anthropic于2026-11-06发布的记忆文章，评估对当前方案/流程的参考价值及调整必要性。起点为干净`main / ca0999ccf580cac9e4f7f545b14e764fdd086a42`；未fetch/pull，不据本地origin判断远端当前状态。

- 新增[专项评估](../research/anthropic-agent-memory-review.md)，同步根README与docs索引。原文、Dreams文档、dynamic workflow cookbook及knowledge-wiki固定版本共同核对；wiki固定commit为`4a4224bdf0e9cfb3332167b69c90457403813625`，不混用目录页旧缓存方案与当前README。三路独立只读核对覆盖合同、流程/评测及配套版本；外部agent-service未重新审计或修改。
- 结论：现行L0–L3、来源直检、快慢路径、CAS/slot、人工保护和生命周期合同保持。值得细化的候选为writer提示/显著性对照、C阶段定向派生复核、后台维护的体积/复用/摊销报告；未将它们写成新增首发义务。原话只证明陈述，不升级客观/医学事实；Agent执行经验和operation状态不混入用户事实。
- 本轮只改研究、入口与交接4份Markdown，`docs/spec-v1/`全部保持HEAD内容，设计仍为V1.2修订2，API/schema、模型/预算/SLO、验收矩阵及A/B/C不变。没有服务源码、依赖、迁移或运行报告；未安装SDK、运行示例、调用付费模型或生产服务。
- 实际执行`git status --short --branch`、`git rev-parse HEAD`、`git diff --check`、`git diff --numstat`、`git diff --quiet HEAD -- docs/spec-v1`及`python3 /private/tmp/mem-you-anthropic-static-check.py`。25份Markdown的202个相对文件链接、51个标题锚点、围栏及35个JSON解析通过；JSON示例与HEAD逐字相同，46处历史绝对链接按既有约定排除。临时检查器初版误删标题中的下划线造成锚点误报，修正后完整重跑通过；脚本属于本机临时验证材料，不是服务或交付依赖。

上述4份文件留在本地，未提交/推送。研究结论不代表合同、模型效果或集成验收通过。后续实施仍按D1–D4；若以后采纳候选实验或启用C，届时同步相关合同与适用验收，不从本文自动启用历史扫描、全库dreaming或真实模型调用。第14.3节的实现未完项保持。

## 18 2026-11-08 写入评测与维护成本方案补充

用户随后授权将写入策略评测、后台维护成本补入04，在06中明确定向派生复核属于C，保持API、数据模型、首发A范围和数值门槛不变，并整体检查。起点仍为`main / ca0999ccf580cac9e4f7f545b14e764fdd086a42`，继承第17节4份本地文档修改；未fetch/pull或覆盖已有内容。

- [04§6.4.1](spec-v1/04-evaluation-and-acceptance.md#641-写入策略的可选对照)增加基础抽取、任务用途指引、候选选择空间的可选对照，固定控制变量、禁止未来信息/封存测试泄漏，分别报告候选、服务拦截和发布后错误。§7.3.1补历史存量、建设/维护/读取/清理、失败及零复用产物、未决费用和摊销口径；费用未决不声称完整总成本或确定已摊销。
- [06§7.3](spec-v1/06-history-ingestion-and-repair.md#73-定向派生复核c扩展)将定向复核明确为C的既有reextract/巩固策略，沿用来源/人工保护/发布/取消/删除门禁，04§10同步C2固定变体。不新增mode、repair_kind、端点或对象；未启用定向复核不影响其他已声明重抽pipeline，A的可靠重试、明确更正和失效不后置。
- 同步整体入口、docs索引、根README与research的后续采纳状态；继续采用V1.2修订2。00–03及05/07全文不变，04检索/抽取基线、效果/容量/时间门槛、原交付顺序及06控制API/持久对象不变，A/B切片逐行保持。
- 主审及三路独立只读检查覆盖评测、费用、C边界和跨册一致性。实际执行`git diff --check`、`git diff --stat/--numstat`及`python3 /private/tmp/mem-you-anthropic-design-check.py`：25份Markdown的216个相对文件链接、64个标题锚点、围栏及35个JSON解析通过；JSON示例与HEAD逐字相同，16张Mermaid与本轮起点相同。16条B、15条G、22条C、12条A及15条H主矩阵逐行未改；46处历史绝对链接按既有约定排除。临时Python标准库检查器另对上述受保护文件/章节及A/B切片做逐字对照，不是运行测试或交付依赖。

当前累计7份Markdown修改留在本地，未提交/推送；01/02及外部agent-service未改。仍无服务源码、依赖、迁移或运行报告，未执行服务/模型效果、付费调用、性能或恢复验收。下一步实施仍按D1–D4；新增可选评测及C规则只在适用时执行，不自动开启扩展。第17节“仅研究、合同未改”是此前快照，本节为后继状态。

## 19 2026-11-09 分层构建与LLM职责阅读补充

用户授权将四层构建/更新/维护、Anthropic形态与L0–L3的对应、LLM/prompt/dreaming职责补入方案，保持API、数据模型及首发范围不变。起点仍为`main / ca0999ccf580cac9e4f7f545b14e764fdd086a42`，继承第18节7份本地修改，未fetch/pull、reset或覆盖已有补充。

- [00§4.1.1–4.1.2](spec-v1/00-boundaries-and-invariants.md#411-各层的构建与维护机制)补各层准入/派生/检索/交付及维护表，用长期回复偏好变化串联新来源、记忆修订、索引刷新与旧包/Host清理；不回改旧原话，不扩大MySQL不可变原消息能力。
- [00§4.5.1–4.5.2](spec-v1/00-boundaries-and-invariants.md#451-llm与prompt的职责)区分LLM语义候选、embedding、程序发布/失效与主Agent职责；Anthropic的wiki正文对应L1可选内容，索引/导航涉及L2，注入由harness执行。Dreaming是后台方式，定向复核/巩固仍属C，A基础抽取/重试/更正不后置，摘要按独立能力启用；明确实际prompt和有用性实现尚未交付。
- 同步两级阅读入口及research后续说明。本轮只修改上述00、spec-v1/README、docs/README、research和交接5份；01–07与本轮起点逐字相同，00除日期说明及上述新增小节外全文相同。API/schema、模型/RRF/预算、数值门槛、A/B/C及验收主矩阵不变，未新增图或模板。
- 主审及两路独立只读复核未发现阻止交付的问题。实际执行`git status --short --branch`、`git rev-parse HEAD`、`git diff --check`、`git diff --stat/--numstat`及`python3 /private/tmp/mem-you-layer-explanation-check.py`：25份Markdown的227个相对文件链接、74个标题锚点、围栏及35个JSON解析通过，JSON与HEAD逐字相同；16张Mermaid及16条B、15条G、22条C、12条A、15条H主矩阵与本轮起点相同。46处历史绝对链接按既有约定排除。临时Python标准库检查器另验证受保护分册全文及00只增解释，不是服务测试或交付依赖。

当前累计8份Markdown修改留在本地，未提交/推送；服务仍无源码、依赖、迁移或运行验收，外部agent-service未读取或修改。此次仅作阅读说明，未调用真实模型或付费服务；下一步实施仍按D1–D4和实际启用能力执行。第18节7份本地修改及其逐字不变范围属于当时快照，以本节为后继状态。

## 20 2026-11-09 Anthropic全部文档复核与Git交付

用户明确授权整体检查第17–19节累计8份文档，无问题后提交并推送。起点仍为`main / ca0999ccf580cac9e4f7f545b14e764fdd086a42`，工作区仅有这8份修改；本轮不扩大到服务实现或外部项目。

- 主审及三路独立只读复核覆盖00分层/LLM、04评测/费用、06的C边界、research一手证据与入口/交接状态，未发现阻止提交的问题。提交前将企业语料53%/61%/48%明确为评分标准达成情况，并将偏好示例写为明确的长期变化；不改实验数字或来源版本。
- 以ca0999为统一基线执行`python3 /private/tmp/mem-you-anthropic-precommit-check.py`、`git diff --check`及暂存后的`git diff --cached --check`。25份Markdown的227个相对文件链接、74个标题锚点、围栏及35个JSON解析通过，JSON示例与基线逐字相同；16张Mermaid与基线相同。16条B、15条G、22条C、12条A及15条H主矩阵逐行不变，46处历史绝对链接按既有约定排除。该统一检查器替代只适用于先前阶段的“00未改”断言，属于本机临时验证材料，不是服务依赖。
- 01/02/03及05/07全文与基线相同；00仅新增解释；04的检索/抽取基线、效果/容量/时间目标、交付顺序及06的控制API/持久对象、A/B切片均保持。继续采用V1.2修订2，不新增接口、数据模型、首发功能或数值门槛。
- 实际执行`git fetch origin main`及`git rev-list --left-right --count HEAD...origin/main`，提交前HEAD与origin/main均为ca0999、分叉计数0/0。Git交付范围限定这8份Markdown，按本次授权提交并正常推送，不强推；含本节的提交及远端同步结果由Git历史和实际命令核对，不在文件内预写包含自身的commit。

第17–19节“未提交/推送”均是对应阶段快照，后继交付以本节及实际Git结果为准。交付仍仅为研究、方案细化与阅读指引；无服务实现、真实模型、合同/集成、性能或恢复验收，未读取密钥或改动外部agent-service。后续开发仍按现行合同及D1–D4推进。

## 21 2026-11-10 Agent Memory七模块文章评估

本轮用户要求阅读桌面Memory技术调研目录中的七模块文章，评估对当前方案及流程的参考价值与调整必要性。起点为`main / 400a911`，工作区干净；未fetch/pull，不据本地引用断言远端当前状态。

- 新增[研究评估](../research/agent-memory-seven-modules-review.md)，同步根README与docs索引。以Python标准库解析本机HTML的`js_content`并核对大小/SHA-256，完整核读正文；正文3张图为远程懒加载且未能读取，不宣称核验图中文字。原HTML未修改或复制进Git，临时纯文不作为持久依赖。
- 对照00–04及06，另核读LangChain官方Memory overview、LangGraph Persistence和2026-06-24工程文章。主审及两路只读分析均认为主要内容已覆盖；值得保留的是分类/职责说明、少量夹具及反馈诊断建议。三路信息源不等于服务内部检索通道，显著性筛选不决定可靠来源保存，执行经验不自动升级为用户事实或系统指令。
- 本轮仅研究、入口与交接4份Markdown变更；`docs/spec-v1/`全文不变，设计继续为V1.2修订2，API/schema、模型/预算/SLO、A/B/C和验收门槛不变。没有开启历史扫描、定向复核、训练或自动学习，也未调用真实模型、付费/生产服务或修改外部agent-service。

- 实际执行`git status --short`、`git diff --check/--stat`、`git diff --quiet HEAD -- docs/spec-v1`和`python3 /private/tmp/mem-you-seven-modules-check.py`。26份Markdown的245个相对文件链接、88个标题锚点、围栏及35个JSON解析通过；既有JSON/Mermaid围栏与HEAD逐字相同，46处历史绝对链接按既有约定排除，本机原HTML摘要复核通过。首次静态检查发现研究报告的两个章节锚点写错，已修正并完整重跑；临时检查器不是服务或交付依赖。报告交叉复核另澄清原生身份晚到不阻塞确定性正式提交，以及原文可直接召回、不以writer为前置。

上述4份文档留在本地，未提交或推送。仍无服务源码、依赖、迁移或运行报告；真实中文效果、合同/集成、成本/容量及恢复验收未执行。候选夹具、诊断与说明优化尚未成为新合同或实现；后续若采纳，按其实际范围同步相关合同及适用验收，实施仍沿现行D1–D4。

## 22 2026-11-10 分类说明 固定变体与反馈诊断补充

用户授权将第21节研究中的三项小幅优化补入现有方案和验收，要求保持API、数据模型和首发范围不变，暂不开发服务，完成后整体检查。起点仍为`main / 400a911`，继承第21节4份本地文档变更，未fetch/pull或覆盖已有内容。

- [00§4.1.3](spec-v1/00-boundaries-and-invariants.md#413-agent信息来源与记忆分类维度)增加Agent三类信息来源、责任方及分类维度表，区分宿主编排与Memory内部检索；不新增知识库、memory_kind或独立组件。[§4.5.3](spec-v1/00-boundaries-and-invariants.md#453-反馈诊断与受控修订)明确诊断后选择提示/策略/工具/代码/夹具修复，反馈不自动升级用户事实或程序指令。
- [04§5.5](spec-v1/04-evaluation-and-acceptance.md#55-记忆触发偏好与事件身份的固定变体)增加五组既有验收变体：无关键词但有适用必要约束、临时/长期偏好变化、重复当轮反馈、同slot人工保护、独立饮水与指定更正。复用C/A/G/W/H的适用ID，不要求跨来源自动合并偏好，不改变原W时间线。[§6.3.1](spec-v1/04-evaluation-and-acceptance.md#631-反馈诊断与修复报告)补六类诊断及最小报告口径，不新增公共日志字段、全量Trace或真实轨迹采集义务。
- 同步spec-v1入口、docs索引、根README和研究采纳状态，累计7份Markdown本地变更；继续采用V1.2修订2。01/02/03及05/06/07全文不变，API/schema、A/B/C、检索/抽取基线、预算/SLO、数值门槛和验收主矩阵均保持。仅新增说明与既有用例的细化，尚无夹具、诊断报告或服务实现。

- 主审及两路只读交叉审查未发现阻断项；按复核建议明确“反馈形成用户新披露”的语境，可信外部回执仍走既有镜像路径。实际执行`git status --short`、`git diff --stat`、`git diff --numstat`、`git diff --check`和`python3 /private/tmp/mem-you-seven-modules-design-check.py`：26份Markdown的264个相对文件链接、106个标题锚点、围栏及35个JSON解析通过；16张Mermaid与本轮起点逐字相同，46处历史绝对链接按既有约定排除。逐字保护检查确认01/02/03/05/06/07全文不变；00/04移除本轮日期说明及四个新增小节后与起点全文相同，87条既有B/G/C/A/H/W主矩阵行保持。spec-v1入口的发布切片及后续章节亦与起点相同。临时标准库检查器为本机静态验证材料，不是交付依赖或服务测试。

上述7份文档仍在本地，未提交或推送；没有新增源码、依赖、迁移或运行报告。本次未调用真实模型、付费/生产服务或修改外部agent-service，真实中文质量、合同/集成、成本/容量及恢复验收均未执行。第21节“合同未改、建议未采纳”是首次研究快照，本节为后继文档状态。后续仍按现行D1–D4建立实现与实际验收，不自动开启C或学习任务。

## 23 2026-11-10 七模块研究与方案验收文档Git交付

用户明确授权将本次调研及方案、验收修改一起提交并推送GitHub。起点为`main / 400a911`，工作区仅有第21–22节的7份Markdown变更。实际执行`git fetch origin main`与`git rev-list --left-right --count HEAD...origin/main`，提交前分叉计数为0/0，远端基线与本地一致。

- 提交范围限定根README、docs索引、本文、spec-v1入口、00、04及七模块研究评估；原HTML、临时检查器、忽略的本地映射和外部项目不纳入提交。交付继续为V1.2修订2文档补充，不新增服务实现。
- 提交前重跑`python3 /private/tmp/mem-you-seven-modules-design-check.py`、`git diff --check`及暂存后的`git diff --cached --check`；26份Markdown的264个相对链接、106个标题锚点、围栏及35个JSON解析通过，16张Mermaid和87条原验收主矩阵行与本轮起点相同。01/02/03/05/06/07全文保持，00/04原有内容逐字保持；API、数据模型、首发范围、算法及数值门槛不变。独立只读复核未发现提交阻断项。
- 本节随上述7份文档按用户授权提交并正常推送`main`，不强推。包含本节的提交与远端同步结果以Git历史及实际命令核对，不在文件内预写包含自身的commit。

第21–22节“未提交/推送”均为当时快照，本节为后继Git交付记录。夹具、诊断报告、服务实现及真实验收仍待按D1–D4交付；本次未调用真实模型、付费/生产服务或修改外部agent-service。

## 24 2026-11-13 Mem0功能部署与Agent集成专项研究

用户要求专门研究Mem0的功能、部署、使用及接入自研Agent、Pi、OpenCode和DeepSeek Harness，形成独立文档。起点为干净 `main / 30797bcb86bbf558bdd30f646caf4d214ebf20fa`；未fetch/pull本仓，不据本地origin引用判断远端状态。

- 新增 [Mem0专项调研](../research/mem0-focused-research.md)，同步根README和docs索引。官方在线资料结合固定公开源码，区分OSS、Platform、REST、远程MCP、官方插件与社区插件；包含部署/API示例、自研适配、宿主兼容性、中文PoC及本项目取舍。
- Mem0固定commit为 `f1791daa86d469249c9b002f62644d58a1eb96a0`，Python 2.2.1、Node 3.3.1、Pi插件0.3.2、OpenCode插件0.4.1；官方DSH固定为 `39163dd30f703a79079e2d2446545cff3c453738`、CLI 0.2.2-rc.3；社区 `light-cheng/DSH-Mem0` 固定为 `21afebc0f7fbecf788a2c7aad3423c0128622e47`、0.3.1。源码只读下载至 `/private/tmp`，不作为跨电脑持久依赖；可追溯URL保存在报告中。
- 关键结论：当前默认add为ADD-only；OSS没有当前Platform的同等Graph/Dream/时间推理；官方Pi/OpenCode插件默认直连Platform，OpenCode固定插件仍为V1接口，V2应走MCP或迁移。新版自托管有dashboard和鉴权，但API key不自动约束业务user scope；删除还需处理history/messages及宿主副本。开发Compose会动态重装无版本引擎，固定Git仍不足以固定运行环境。
- 主审及三路只读交叉复核后，补明JWT_SECRET在鉴权开启时必填、Pi自动采集的项目scope及DSH使用DeepSeek模型和接记忆的区别。报告对配置组合、静态判断和已交付插件分别标注，不声称已联调。
- 实际执行 `git status --short --branch`、`git rev-parse HEAD`、公开源码clone及版本核对、`git diff --check`、`git diff --quiet HEAD -- docs/spec-v1` 和 `python3 /private/tmp/mem0-focused-doc-check.py`。27份Markdown的283个相对文件/页内链接、116个标题锚点、围栏及38个JSON解析通过；报告3段Python经AST解析、1段JavaScript经Node语法检查、4段shell经zsh语法检查、1段YAML经Ruby标准库解析，41个固定源码路径均存在。46处历史绝对链接按既有约定排除。检查器是本机临时文档验证材料，不是服务测试或交付依赖。

本轮仅4份文档新增/修改，留在本地，未提交或推送；`docs/spec-v1/`全文保持。未安装SDK或插件、启动服务/数据库、注册托管账号、读取真实密钥、调用模型或改动外部agent-service。仍无本服务源码、依赖清单、迁移或运行验收；真实部署、中文效果、费用、插件兼容和生命周期验收待后续明确范围后执行。本次不自动引入Mem0依赖、更换架构或启用历史扫描。

## 25 2026-11-13 Mem0整体复核与Git交付

用户明确授权整体检查本次Mem0调研及相关文档，修正问题后提交并推送GitHub。起点仍为 `main / 30797bcb86bbf558bdd30f646caf4d214ebf20fa`，工作区仅有第24节的4份文档新增/修改；继承研究内容，不覆盖其他工作。

- 主审及三路只读复核覆盖整份报告、部署/API、Pi/OpenCode/DSH、导航和交接。发现并补齐遗漏的Mem0官方 `@mem0/deepseek-plugin`：固定manifest为0.3.2、developer preview，开发依赖对应DSH 0.1.1-rc.2，连接Platform。报告导言、总表、版本和§10.2同步增加；社区插件及自研路径顺延。当前DSH 0.2的首请求输入可见时序风险按源码明确，未误称实机验证或所有hook失效。
- 增量再经独立复核，未发现提交阻断项。重跑 `python3 /private/tmp/mem0-focused-doc-check.py` 及 `git diff --check`，文档链接/锚点、围栏和38个JSON解析通过；报告3段Python、1段JavaScript、5段shell、1段YAML语法通过，46个固定源码路径存在。现行 `docs/spec-v1/` 全文与起点一致；既有合同、JSON/Mermaid及验收矩阵不变。临时检查器和外部源码不纳入Git。
- 已执行 `git -c http.proxy= -c https.proxy= fetch origin main` 及 `git rev-list --left-right --count HEAD...origin/main`，提交前分叉计数为0/0。交付范围限定根README、docs索引、本文及 [Mem0专项调研](../research/mem0-focused-research.md)；按本次授权提交并正常推送main，不强推。包含本节的提交与最终远端同步结果以Git历史及实际命令核对，不在文件内预写自身commit。

第24节未fetch/未提交及41个源码路径、4段shell是研究阶段快照，本节记录后继复核和Git交付。此次仍仅交付研究文档；未安装SDK/插件、启动服务、调用真实模型或修改外部agent-service，真实部署、中文效果、费用、插件兼容和生命周期验收仍待后续执行。

## 26 2026-11-13 Mem0自托管与agent-service接入Handbook

用户要求形成两份操作手册，分别说明Mem0开源自部署和现有自研agent-service接入方法。起点为干净 `main / 9d91d7612286e48ed9268311a7a786bfb12358fb`。外仓只读核对为干净 `main / 6870e7346d98ef193de51e8f328e1f967066da2a`，本轮结束时仍相同；没有读取其真实配置、原私有验收或修改外仓。未fetch/pull本仓或重启任何既有环境。

- 新增 [自托管部署Handbook](handbooks/mem0-self-hosted-deployment.md) 和 [agent-service接入Handbook](handbooks/mem0-agent-service-integration.md)，同步根README、docs索引及研究入口。部署附5份样例：固定源码Dockerfile、独立Compose、无密钥.env.example、dockerignore及手动HTTP检查脚本；它们需复制到独立Mem0 checkout使用，不是本项目MemoryService实现。
- 默认部署主线为固定Mem0源码、PostgreSQL/SQLite与dashboard自托管、OpenAI抽取/embedding；不需要Platform账号，但模型费用单列。模板移除启动时动态pip和reload，仅发布loopback端口，区分后台API key与业务owner。手册补充私有目录Git忽略、向导模型调用副作用、配置优先级、完整持久化范围、拒绝覆盖的停写备份及恢复门禁。
- 当前agent-service使用Pi agent-core，Host没有动态memory接口，现成memory-injection仅静态字符串。接入手册区分App后端合成POC、待开发Runtime适配和工具路线；说明冻结完整input/检索快照、unknown核对和防写回回声。外仓设计11仍待开发，且首包排除动态业务memory，不能据此宣称Mem0自动接入已具备。
- 主审与三路只读复核已收口数据库密码来源一致、备份覆盖/失败、日志脚本PYTHONPATH、向导副作用及receipt原子更新和owner检查。实际运行 `PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/mem0-handbooks-check.py`、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/mem0-handbooks-smoke-offline-check.py`、检查脚本的 `--help`、`git diff --check` 及两仓状态/HEAD核对。文档相对链接/标题锚点、围栏与JSON解析通过；新手册12段shell、4段JavaScript、2段嵌入Python、1份YAML、1份Python脚本及20处固定源码路径静态检查通过，Compose关键约束符合预期。手动检查脚本的3个离线fake transport场景通过：成功CRUD、add未知不重试、错误owner阻止后续修改。临时检查器和fake响应不作为真实服务/模型验收。

当前shell未找到Docker CLI，因此未执行镜像构建、`docker compose config`、容器启动或实际部署。未安装SDK/插件、调用模型、配置真实密钥、实现或联调Mem0适配，也未修改/启动外部agent-service。`docs/spec-v1/`全文保持，现行API、A/B/C及数值门槛不变；本服务仍未实现。此次新增/修改共11份文件留在本地，未提交或推送。后续若要执行部署或接入，实现与具名预算、环境及验收范围需按实际任务确定。

## 27 2026-11-13 Handbook整体复核 设计对比与Git交付

用户明确授权整体检查两份Handbook、部署模板和相关文档后提交推送，并要求进一步分析当前设计相对Mem0可借鉴的内容。起点仍为 `main / 9d91d7612286e48ed9268311a7a786bfb12358fb`，继承第26节的11份本地文件变更；外部agent-service仍为干净6870e734，不修改其源码或运行环境。

- 两份手册及5份样例重新经主审和独立只读复核。修正dashboard容器缺DASHBOARD_URL导致本机HTTP refresh cookie策略不明确的问题，API/dashboard使用相同值；补SQLite宿主目录权限。手动检查脚本增加search/history畸形结果结构校验，统一受控失败并保留receipt，避免未捕获异常。
- 新增 [Mem0设计对比](../research/mem0-design-comparison.md)，同步根README、docs索引和专项研究入口。结论区分已覆盖合同与真实实施缺口，建议优先落实自己的部署/SDK、writer模板与有界上下文、最小provider接口、可读诊断及公平Mem0对照；细粒度slot、图、reranker和自动巩固按需求/效果证据另评审。D1/D2交付界限、writer策略修订与embedding表示代际、独立控制日志及人工保护保持，不改spec-v1。
- 实际重跑 `PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/mem0-handbooks-check.py`、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/mem0-handbooks-smoke-offline-check.py`、`git diff --check` 及合同未改检查。30份Markdown的相对链接/锚点、围栏和40个JSON解析通过；手册13段shell、4段JavaScript、2段嵌入Python、YAML及Python样例、24处手册/新报告固定源码路径检查通过，原专项研究46处固定源码路径保持可核。7个离线fake transport场景通过：只读无写入、成功CRUD、add未知不重试、错误owner阻止修改、搜索null/坏row及history坏row受控失败。没有把fake场景或静态检查当成真实部署/模型验收。
- 已执行 `git -c http.proxy= -c https.proxy= fetch origin main`，`git rev-list --left-right --count HEAD...origin/main` 为0/0。交付范围是两份Handbook、5份样例、新对比报告、根README、docs索引、原专项研究和本文共12份文件；暂存后核对文件集合和 `git diff --cached --check`，按用户授权提交并正常推送main，不强推。包含本节的提交及远端同步结果由实际Git命令核对，不预写自身commit。

第26节未fetch/未提交及3个离线场景是整理阶段快照，本节记录后继复核和Git交付。本次仍未构建或启动Docker、安装SDK/插件、读取真实密钥、调用模型、实现/联调Mem0接入或改动外部agent-service；本服务仍未实现。现行API、数据模型、A/B/C、模型/排序基线、数值门槛和验收矩阵均保持，建议尚未采纳为新的合同义务。


## 28 2026-11-15 Agent记忆Hook映射与完整时序

用户要求结合现有agent-service和Memory方案，梳理检索、写入、更新的接入阶段、每轮接口、完整时序及缺口。本仓核对起点为干净 `main / 83c588a95d9deb0b9b7899ab91d0d7af027b0f8f`；外仓为干净 `main / 6870e7346d98ef193de51e8f328e1f967066da2a`。未fetch/pull、读真实配置或运行项目服务。

- 新增 [Hook与时序接入地图](handbooks/agent-memory-hook-integration.md)，更新docs索引；固定外仓源码链接，区分现有middleware/observer、拟新增Host接点及现行Memory接口。附正常一轮与正式更正/消费者清理两张Mermaid图，解释4次/7次请求的条件示例及确定性skip。
- 三路只读核查覆盖Hook真实时序、输入commit/原生身份、工具回执、摘要、GET/SSE交付、合同与能力切片；两路再独立审阅成稿。明确beforePrompt尚未持久输入、beforeModelStep不得改消息、压缩可先于主模型、PostToolUse只有观察元数据、Stop晚于流式发布；可靠来源、动态证据及完整失效仍需开发。
- 实际执行两仓 `git status --short --branch`、`git rev-parse HEAD`，定向 `rg`/`nl`/`sed` 源码核对，`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/mem0-focused-doc-check.py`、16处固定源码文件/行号核查、`git diff --check`、`git diff --quiet HEAD -- docs/spec-v1`，以及 `node /private/tmp/mem-you-hook-mermaid-qa.cjs`。文档相对链接/锚点、围栏与40个JSON解析通过，现行spec-v1全文未改；两张Mermaid经本机Obsidian附带库解析、实际渲染并查看。Chrome初次受沙箱限制SIGABRT，随后经自动审查允许的临时独立无头浏览器完成，页面网络请求阻断，不使用现有浏览器profile或访问服务。临时检查器/PNG仅为本机文档验证材料，不是服务依赖。
- 本轮期间工作区出现其他并行任务的根README修改、Mem0生产部署文档及production模板，原样保留，不计入本轮Hook说明交付。本文及docs索引如后续并行更新，以实际文件合并核对，不覆盖他人内容。

本轮本地变更为接入地图、docs索引及本交接记录，未提交或推送；未修改外部agent-service。MemoryService、动态MemoryAdapter和full_lifecycle仍未实现/联调，未执行HTTP/数据库/模型/性能/恢复验收。后续按04的D1–D4推进，拟新增Host接口在外仓实施前独立冻结；不自动启用历史扫描、MCP或后台巩固。


## 29 2026-11-15 Mem0生产部署与多实例改造Handbook

用户要求形成远程数据库等中间件的生产部署手册，并单独说明Mem0多实例改造、步骤和限制，同步相关文档。起点为干净 `main / 83c588a95d9deb0b9b7899ab91d0d7af027b0f8f`。沿用Mem0固定 `f1791daa86d469249c9b002f62644d58a1eb96a0`、Python 2.2.1，结合官方在线文档及本机临时checkout只读核查；未fetch/pull本仓或操作外部agent-service。

- 新增 [生产部署Handbook](handbooks/mem0-production-deployment.md) 与 [production样例](handbooks/examples/mem0/production/README.md)（Compose、无秘密.env.example及说明）。主线是单API实例、远程PG向量／应用库、远程模型、独立迁移、非root只读根目录、CA及verify-full、受控初始化与网关、分层验收、停写备份恢复和升级。原版history/messages仍为本地SQLite例外，不把它写成全部数据库远程化或集群已具备。
- 多实例部分列出待开发的PG history/messages接口和全部构造路径替换、停写迁移及回退界限、统一配置/JWT/应用库、持久写入协调与幂等、CAS、未知付费调用和跨存储部分失败、删除发布栅栏及8项故障验收。没有实现这些改造，不新增Mem0现成配置或承诺。
- 更新原自托管／接入手册、根README、docs索引、专项研究和设计对比的入口与部署边界；dockerignore补充排除deploy.production的private/state/backups，避免以后重建发送敏感构建上下文。两路只读复核后修正TTY输入、目录准备顺序、向量/实体按需建库对象说明，以及应用库Settings可能含明文秘密的备份处理。
- 实际执行 `git status --short --branch`、定向源码/官方资料核对、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/mem0-production-handbook-check.py`、`git diff --check` 和 `git diff --quiet HEAD -- docs/spec-v1`。全仓Markdown相对链接/标题锚点、围栏与JSON解析通过，手册shell/JavaScript/嵌入Python语法和固定源码路径通过；新增production YAML含继承配置、8项Compose参数、4段样例shell及嵌入Python静态检查通过。关键断言覆盖无本地PG/无运行期build、单worker、独占migration profile、loopback端口、非root/只读、TLS与持久目录。检查器只存本机临时目录，不是生产验收或交付依赖。
- 工作期间出现第28节并行Hook地图及其docs索引/交接更新，原样保留；本轮在现有实际文件上追加入口和本节，没有覆盖该文档或把其成果算作本轮Mem0部署实现。

当前shell没有Docker CLI，未执行docker compose config、镜像构建/推送、数据库初始化/迁移、远程TLS握手、真实模型、容量或恢复演练。新增生产手册及样例仍需在隔离预生产环境完成实际验收；多实例及全部数据库远程化要先开发相应适配。没有读取真实密钥、修改外部agent-service或变更spec-v1合同。本轮文件留在本地，未提交或推送；mem-you-service仍无可运行服务实现。


## 30 2026-11-15 Mem0生产Handbook整体复核与Git交付

用户明确授权整体检查生产部署Handbook、模板及相关文档，修正后提交并推送GitHub。起点为 `main / 83c588a95d9deb0b9b7899ab91d0d7af027b0f8f`，继承第29节本地生产部署材料；工作区另有第28节并行Hook文档及共享索引/交接变更，不纳入本次生产部署提交。

- 主审及三路独立只读复核覆盖生产手册、Compose/环境样例、Dockerfile、Dockerignore、现有手册与研究导航。补明确的部署目录切换，将needsSetup精确为账号状态；构建时归一纯代码权限以兼容严格umask checkout及非root运行，未放宽private/state权限。
- 摘要检查增加拒绝同名shell导出及Compose控制变量覆盖，确保检查和部署使用同一配置上下文；补无模型双库TLS探测，明确应用库走db.engine、向量只核环境默认连接，不验证/configure覆盖或替代证书负例验收。修正后增量复核无剩余提交阻断项。
- 重跑 `PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/mem0-production-handbook-check.py`、`git diff --check` 与合同未改检查；Markdown相对链接/锚点、围栏、JSON、shell/JavaScript/嵌入Python、固定源码路径及生产YAML/8项参数检查通过。另有6个合成digest/环境覆盖正反例与严格umask代码权限夹具通过，均未执行Docker、网络数据库或模型调用。暂存后另核对实际提交树的文件范围、链接和静态检查，防止本地并行文档掩盖缺失链接。
- 已执行 `git -c http.proxy= -c https.proxy= fetch origin main`，提交前分叉计数0/0。交付限定生产手册及3份production样例、Dockerfile/Dockerignore、原两份Mem0手册、两份研究、根README、docs索引和本文共13份文件；共享索引与交接按内容分开暂存。第28节并行Hook材料保留本地，交接编号保留其位置，不提交未获本次授权的接入地图。按授权正常提交并推送main，不强推；最终提交与远端同步以实际Git命令和历史核对，不预写包含自身的commit。

第29节“未提交/推送”是前一阶段快照，本节记录后继复核与Git交付。当前仍无Docker CLI，未构建/推送Mem0镜像、部署服务、运行数据库迁移、真实TLS/模型/容量/恢复验收；history远程化及多实例改造也未实现。未读真实密钥、修改外部agent-service或变更spec-v1合同；本项目MemoryService仍未实现。


## 31 2026-11-16 Hook接入地图整体复核与Git交付

用户明确授权将此前并行保留的Hook接入地图、索引和交接记录整体复核、修正后提交并推送。起点为 `main / 6d25a58dbd4be263f1cbbd7ff5fbc7fd997d026c`，工作区仅有本文、docs索引及未跟踪的 [Hook接入地图](handbooks/agent-memory-hook-integration.md)；外部agent-service核对仍为干净 `main / 6870e7346d98ef193de51e8f328e1f967066da2a`。第28–30节的“Hook留本地”是此前阶段快照，本节为后继交付记录。

- 主审和三路独立只读复核覆盖真实middleware/observer、输入持久化、摘要/水合、工具回执、主模型及fallback、流式与GET/SSE出口、现行Memory合同和两张时序图。原有“现成能力／拟新增职责”边界保持，未把说明图当作已实现接口。
- 修正fence关闭条件：已committed动作须核对本action的Memory applied回执／连续barrier；尚未发送且已持久取消，或权威终态证明未提交且不会迟到提交的动作，可依相应证明关闭；unknown、超时、NOT_FOUND或lease到期不构成证明，消费者清理仍独立确认。
- 明确4次／7次仅为每批不超过32包、一次最终交付校验的条件示例，额外工具、分批、刷新和流式／重放出口新增校验另计。更正图对齐03的工具前validate→持久pending fence→records.correct顺序。地图核对日期及当前本仓基线同步更新，历史第28节不覆盖改写。
- 实际执行两仓状态/HEAD核对、固定源码路径及行号检查、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/mem0-focused-doc-check.py`、`git diff --check`、`git diff --quiet HEAD -- docs/spec-v1` 与 `node /private/tmp/mem-you-hook-mermaid-qa.cjs`。文档链接/锚点、围栏及40个JSON解析通过；两图经临时独立无头浏览器解析、渲染并查看，网络请求阻断，不使用现有浏览器profile。临时脚本/图片不纳入Git，也不是服务测试或交付依赖。
- 已执行 `git -c http.proxy= -c https.proxy= fetch origin main`，核对分叉为0/0。提交范围限定地图、docs索引和本文3份文件；暂存后再核文件集合与空白检查，按授权正常提交并推送main，不强推。包含本节的提交及远端同步以实际Git结果核对，不预写自身commit。

本次仅交付说明文档；未改外仓、运行真实Memory/产品API、数据库或模型，未执行HTTP/集成/容量/恢复验收。现行spec-v1合同与Mem0生产模板均未修改；动态MemoryAdapter、Host接入及完整生命周期仍待实现。


## 32 2026-11-16 Hindsight专项调研与设计评估

用户要求阅读Hindsight开源项目，评估其学习/更新机制对当前方案及流程的参考价值与优化必要性。起点为干净 `main / 547c659fd6be3af97d59292b7fa83cbd7fe2103b`；未fetch/pull本仓，不据本地origin判断远端当前状态。

- 新增 [专项评估](../research/hindsight-design-review.md)，同步根README与docs索引。固定公开源码为 `b92ceb180e349a456d2b5454575067b6ff0f6306`、API-slim 1.2.1、MIT；源码只读clone至 `/private/tmp/mem-you-hindsight-review`，不作为跨电脑持久依赖。旧框架研究的1.1.0快照保留，本次以固定新版本及官方文档/论文分别说明，不混用论文opinion网络和当前接口。
- 结论：现行职责、L0–L3、快慢路径及生命周期合同保持；优先借鉴writer具体规则、原子任务/发布重核、派生新鲜度诊断和分阶段评测。长时间窗分散召回、图/重排、主题缓存及细粒度事件按效果另评审；Hindsight已是04允许的可选对照，不增首发义务。服务内reflect与同reader下recall分开比较，总成本包括后台维护。
- 核对并承认其已有operation重放、文档/观察删除及服务端读写scope扩展；同时区分body hash合同、best effort主题刷新与我方失效门禁、消费者清理和恢复控制。中文抽取、embedding、词法、reranker及时间规则分别核对，不将默认英文embedding/native词法当成完整中文配置。
- 主审与三路独立只读复核覆盖现行合同、外部机制、生命周期及成稿。修正内部章节锚点与D1/D3交付归属，精化原文保存可关闭、旧状态括注上限及固定源码引用。实际执行本仓状态/HEAD核对、公开源码clone与版本/定向源码读取、`git diff --check`、`git diff --quiet HEAD -- docs/spec-v1`、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/mem-you-hindsight-doc-check.py`。检查范围为本轮4份Markdown的相对链接/标题锚点、围栏与固定源码路径/行号；现行spec-v1全文及原有JSON/Mermaid围栏保持。临时检查器不是服务测试或交付依赖。

本轮仅4份研究/入口/交接文档新增或修改，留在本地，未提交或推送。未安装依赖、部署Hindsight、调用真实模型/生产服务、读取密钥或审计/修改外部agent-service；本服务、动态MemoryAdapter及完整生命周期仍未实现，合同/集成/中文效果/容量/恢复验收均未执行。候选建议不修改现行API、数据模型、检索参数、预算/SLO或A/B/C；后续仍按D1–D4及明确的实验范围继续，不自动启用历史扫描、C阶段巩固或reflect。


## 33 2026-11-16 Hindsight整体复核与Git交付

用户明确授权整体检查本次Hindsight调研及相关文档，修正后提交推送GitHub，暂不开发服务。起点仍为 `main / 547c659fd6be3af97d59292b7fa83cbd7fe2103b`，继承第32节的4份本地文档变更；没有其他工作区修改。

- 主审与三路独立只读复核覆盖固定源码机制、生命周期/鉴权、现行合同及入口/交接一致性。补全时间比较：prompt强调陈述时间，程序综合mentioned/occurred字段生成排序与较旧标记；同commit的observations文档与源码mission差异改用固定文档链接，旧状态括注限制与支持事实保留分开说明。
- 限定增量文档更新的hash/chunk重核及回退full retain，不将其等同本项目source_version CAS；删除依赖重排队明确参考D3。补充单个主题检查与批量管理列表的陈旧性差异，列表“up to date”及刷新排队不作为正文交付或清理完成证明。相关增量经独立复核，未发现剩余提交阻断问题。
- 实际执行 `PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/mem-you-hindsight-precommit-check.py`、`git diff --check`、`git diff --quiet HEAD -- docs/spec-v1`。检查仓库34份Markdown的相对文件/标题链接、围栏与40个JSON解析，以及30处固定源码路径/行号，均通过；现行spec-v1全文与原有JSON/Mermaid围栏相对547c659保持。临时检查器初次把代码内正则误判为Markdown引用，排除行内代码后完整重跑通过；检查器不纳入Git，也不是服务测试或交付依赖。
- 已执行 `git -c http.proxy= -c https.proxy= fetch origin main`，提交前 `git rev-list --left-right --count HEAD...origin/main` 为0/0。交付范围限定根README、docs索引、本文及Hindsight专项评估4份Markdown；暂存后另核文件集合、内容与空白检查，按用户授权正常提交并推送main，不强推。包含本节的提交及最终远端同步以实际Git命令和历史核对，不预写自身commit。

第32节“未提交/推送”是研究阶段快照，本节为后继复核及Git交付记录。此次只交付研究文档，未开发/部署服务、安装依赖、调用真实模型或改动外部agent-service；现行API、schema、A/B/C、检索基线、数值门槛和验收矩阵均保持。真实中文效果、集成、容量、费用及恢复验收仍待后续按明确范围执行。


## 34 2026-11-18 Hindsight架构说明 自部署与宿主接入Handbook

用户要求说明Hindsight核心方案/架构理念，并参考Mem0方式形成自部署和现有agent-service接入两份手册，暂不实际部署或开发服务。起点为干净 `main / 62c5f297f249e79279fd1184d94ef01cb74292df`；未fetch/pull本仓，不据本地origin引用判断远端当前状态。

- 新增 [Hindsight自部署Handbook](handbooks/hindsight-self-hosted-deployment.md) 与 [agent-service接入Handbook](handbooks/hindsight-agent-service-integration.md)，附5份无密钥部署模板（Compose、薄包装Dockerfile、环境样例、包装构建排除项及扩展初始化SQL）。研究补§1.1–1.2核心理念、数据处理图与运行组件，两级入口同步；现行spec-v1合同未改。
- 沿用固定Hindsight `b92ceb180e349a456d2b5454575067b6ff0f6306`、API/TS客户端1.2.1，并浏览官方安装/服务/操作资料。源码与官网概述不一致处以固定实现说明。外仓agent-service重新只读核对仍为干净 `main / 6870e7346d98ef193de51e8f328e1f967066da2a`，未读真实配置或修改外仓。
- 部署主线为固定源码构建standalone、独立PG17+pgvector+PGroonga、中文BGE-M3与hs-rerank、本机18889/19999和共享Bearer key；关闭初始归纳、显式跳过默认启动LLM验证，真实retain/归纳/reflect及模型探测另列费用。附未知结果、文档/操作payload残留、持久化、停写备份及全新project中仅数据库封闭恢复步骤，拒绝已有恢复卷；不把模板称为已验收生产或HA方案。
- 接入区分可信App合成POC、正式Runtime待开发路线及工具/MCP；说明稳定owner-bank、原输入与合成input分离、异步UUID/body冻结、跨session读取、防回声、更新/删除及所有Host副本清理边界。时序图明确工具前validate、稳定action/fence、同事件Outbox连续应用及独立消费者ACK；Hindsight操作完成不能替代本项目applied/屏障或完整遗忘。
- 主审及独立复核覆盖固定接口、配置、宿主/合同和架构语义。修正畸形JSON错误可能回显正文、默认启动付费探测、无效bank读取路径、bank创建字段与配置覆盖边界及恢复前置失败后继续执行等问题。实际执行 `PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-handbooks-check.py`、Ruby YAML及模板断言、shell/JavaScript/嵌入Python语法与inline JSON检查、`git diff --check`及spec-v1保护核对。3张新增Mermaid图经临时独立无头浏览器解析/渲染并查看；浏览器阻断网络，不访问服务或使用现有profile。首次渲染受沙箱限制SIGABRT，随后经自动审查允许完成；临时检查器和图片不纳入Git。

本轮11份文件新增或修改，保留本地，未提交或推送。当前shell仍无Docker CLI，未执行Compose配置展开/构建/启动、数据库初始化/恢复、SDK安装或真实API/模型调用；未开发本项目服务或外部Runtime。文档静态通过不代表真实部署、中文效果、费用、并发/删除或full_lifecycle验收；后续按明确环境/预算与D1–D4继续，手册中的命令仅供后续实施。


## 35 2026-11-18 Hindsight Handbook整体复核与Git交付

用户明确授权整体检查两份Hindsight Handbook、部署模板及相关文档，修正后提交并推送GitHub，暂不实际部署或开发服务。起点为 `main / 62c5f297f249e79279fd1184d94ef01cb74292df`，继承第34节的11份本地文档/样例变更，没有其他工作区修改。

- 主审与三路独立只读复核覆盖部署步骤/模板、固定REST/SDK、agent-service真实宿主及现行合同、架构图和入口/交接一致性。Hindsight仍固定b92ceb1、API/TS 1.2.1；外仓只读核对仍为干净6870e734，未修改外仓或读取真实配置。现行spec-v1、A/B/C、D1–D4、API/schema、检索基线及数值门槛均保持。
- 修正准备目录失败后仍checkout/复制、构建失败后仍启动旧tag、一次性请求创建失败后仍发送旧文件三类控制流；读operation的步骤独立于发送，unknown只核原UUID。首次安装明确新目录不等于新数据库，拒绝同名project容器/卷及相关宿主环境/Compose控制变量覆盖；已有实例必须使用原配置恢复。修正后的增量经独立复核，未发现剩余文档提交阻断问题。
- 实际执行 `PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-handbooks-check.py`、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-handbooks-guard-check.py`、YAML/模板静态断言及 `git diff --check`、spec-v1保护检查。全仓36份Markdown的相对链接/锚点、围栏、JSON和固定源码引用检查通过；手册shell、JavaScript、嵌入Python及inline JSON语法通过。11个离线合成保护场景验证目录/旧请求拒绝、同名容器或卷、配置覆盖、构建失败和发送未知后的只读核对，Docker/Git/curl均由临时替身命令代替，未连接真实服务。3张新增图的实际渲染/查看沿用第34节，相关图未在本轮修改；临时脚本和图片不纳入Git。
- 已执行 `git -c http.proxy= -c https.proxy= fetch origin main`，提交前分叉为0/0。交付限定两份Hindsight Handbook、5份部署模板、研究架构补充、根README、docs索引和本文共11份文件；暂存后再核文件集合、内容及空白检查，按本次授权正常提交并推送main，不强推。包含本节的提交及最终远端同步以实际Git命令和历史核对，不预写自身commit。

第34节“保留本地、未提交推送”是编写阶段快照，本节记录后继复核与Git交付。当前shell无Docker CLI，未执行真实Compose配置展开、镜像构建/部署、数据库初始化/恢复、模型调用或Runtime开发；静态与离线合成检查不构成真实部署、中文质量、费用、容量/恢复或full_lifecycle验收。


## 36 2026-11-18 Mem0检索写入决策与AgentLoop接入补充

用户要求把宿主/主Agent/LLM的检索与写入决策、每turn/step频率、AgentLoop时序及代码改造位置补入现有Mem0接入Handbook，暂不修改代码。起点为 `main / eea1ca52cd1b4f2a8ea09f47c0816c2b28876eca`；继承并保留并行Hindsight生产手册、模板与相关导航的本地改动。外仓重新只读核对仍为干净 `main / 6870e7346d98ef193de51e8f328e1f967066da2a`。

- 扩充 [Mem0接入Handbook第6节](handbooks/mem0-agent-service-integration.md#6-路线b的runtime实施步骤)，同步docs索引。说明宿主控制可信scope、首次召回和来源采集；主Agent受控工具补查；Mem0抽取LLM提炼零到多条记忆。初始决策按turn持久，后续step/fallback复用，steer新增item按来源版本建任务、必要时开查询新revision。
- 补充读写决策样例、REST调用频率表、目标时序图及固定源码改造位置。原输入持久后可建任务；冻结首次召回快照前不执行本轮add，无可靠来源排除且可能补查时延后至turn结束。写任务由持久状态恢复，不依赖Stop通知；自动采集与显式记忆避免两路重复，更正/删除不依靠ADD-only自动覆盖。
- 区分Mem0原生search/add、宿主拟新增适配能力及本项目prepare/skip、bundle validate合同；小LLM分类跳过仅作为Mem0效果实验候选，不改现行自由输入/确定性路径边界。新增验证项供以后实施，尚无Runtime集成结果。
- 主审及独立只读复核后，补明memory准入独立于现有lifecycle Hook开关、普通/fallback两路覆盖，以及原生item与任务建档的同事务/可恢复扫描。实际执行两仓Git状态/HEAD、定向源码核对、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/mem0-integration-decisions-check.py`、`git diff --check`及spec-v1保护核对。3份相关Markdown的相对链接/锚点、围栏、27处固定agent-service源码路径/行号、4段原有JavaScript及1段JSON检查通过；现有JavaScript/JSON和外仓工作区保持。新增Mermaid图经 `node /private/tmp/mem0-integration-decisions-mermaid.cjs` 离线解析/渲染并查看，临时独立无头浏览器阻断网络，不使用现有profile。临时检查器和图片不纳入Git。

本轮仅修改Mem0接入Handbook、docs索引及本文，保留并行Hindsight本地内容；未修改外部agent-service、部署模板或现行spec-v1，未部署/调用服务或真实模型，编写阶段未提交或推送。动态MemoryAdapter、持久任务及完整生命周期仍待开发；静态文档检查不构成Runtime集成、真实中文效果或恢复验收。

### 36.1 Mem0接入补充整体复核与Git交付

用户后继明确授权整体复核本次Mem0接入补充及索引、交接，确认后提交并推送，仍限文档。起点保持 `main / eea1ca52cd1b4f2a8ea09f47c0816c2b28876eca`；外仓重新核为干净6870e734。主审及两路独立只读复核覆盖规则/主Agent/抽取LLM分工、turn/step计数、同轮读写、实际Host/Pi接点及现行合同，未发现剩余提交阻断问题。

- 复核确认：初始召回由可信宿主编排，主Agent工具补查与Mem0抽取分别执行；3step示例计数为2次search加1次add，排除Mem0内部检索/抽取；steer按新item及必要revision处理，fallback复用快照。原生输入提交、可靠任务、摘要独立路径、可选Hook开关和Stop通知的边界与固定源码一致。
- 实际重跑 `PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/mem0-integration-decisions-check.py`、`git diff --check`及spec-v1保护核对；3份相关Markdown的链接/锚点、围栏、27处固定源码路径/行号、4段JavaScript与1段JSON检查通过。时序图源码未改，沿用本节已记录的实际离线渲染/查看，并重新对照其成功/可信skip路径和故障说明；临时检查器与图片不纳入Git。
- 已执行 `git -c http.proxy= -c https.proxy= fetch origin main`，本次提交前分叉为0/0。交付限定Mem0接入Handbook、docs索引中的Mem0段落及本文第36节/相应入口共3份Markdown；共享文件只暂存本次内容，保留并行Hindsight变更在工作区。暂存后检查完整文件集合、发布版本的链接及空白，按授权正常提交并推送main，不强推；最终SHA与远端同步结果以实际Git及本轮回执为准。

前述“编写阶段未提交”是补充阶段快照，本小节记录后继复核与Git交付。此次没有修改代码、合同或部署模板，也未调用服务、模型或执行产品测试；动态Mem0接入及完整生命周期仍待实施验收。


## 37 2026-11-18 Hindsight生产部署与多实例配置Handbook

用户要求参考Mem0生产手册，另写Hindsight远程数据库等中间件、API/worker分离及多实例生产部署Handbook，暂不实际部署或开发服务。起点为干净 `main / eea1ca52cd1b4f2a8ea09f47c0816c2b28876eca`；未fetch/pull本仓。工作期间出现第36节Mem0接入补充及共享索引/交接变更，原样保留，不算作本轮生产手册成果。

- 新增 [Hindsight生产部署Handbook](handbooks/hindsight-production-deployment.md) 及 [production候选模板](handbooks/examples/hindsight/production/README.md)：Compose、非秘密.env.example、runtime/migration环境样例和说明，共6份新文件；同步根README、docs索引、既有Hindsight两份手册、专项研究及本节。沿用固定Hindsight `b92ceb180e349a456d2b5454575067b6ff0f6306`、API-slim 1.2.1，并核官方服务/配置、asyncpg和PostgreSQL资料。
- 主线为远程PG17主库＋pgvector＋PGroonga、远程LLM/两个TEI、同digest api-only镜像、独占迁移、非root只读运行和1+1→2+2。说明无密码DSN、verify-full/CA/passfile及运行/迁移双driver探测；运行期动态索引仍需owner权限，未宣称纯DML角色分离。原版共享PG队列和多worker已有支持，不套用Mem0的SQLite迁移缺口。
- 主审与三路分工/交叉复核涵盖固定源码、worker回收、正文和模板。修正默认归纳预留2配总槽2导致普通任务无共享槽的问题，显式设预留0；统一DB/DNS/schema/ID，启动等待ready，升级先停API/worker及维护再备份。初始化保护改为显式依赖链，避免子shell位于&&左侧时set-e失效；补全拒绝已有目录和同名project、环境覆盖、模型启动探测费用、稳定worker身份及隔离后释放、连接池/副本预算、TLS/LB/MCP、备份恢复和待开发矩阵。
- 实际执行 `PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-production-doc-check.py`、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-production-static-check.py`、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-production-init-check.py`、`git diff --check` 及spec-v1保护核对。全仓Markdown相对链接/锚点、围栏/JSON与固定源码路径检查、变更文档shell/JavaScript/嵌入Python语法、5服务YAML继承及关键配置断言均通过。10个离线配置场景核对digest、配置覆盖、worker ID、权限、缺CA、同名资源及Docker查询失败，另5个初始化场景核对已有目录/私有文件拒绝、复制失败即停及不覆盖；仅用临时替身Docker和合成文件，fixture仅映射passfile的UID元数据，未读取凭证内容。生产拓扑图经临时独立无头浏览器离线解析/渲染并查看，网络阻断、不使用现有profile；临时脚本/图片不纳入Git。

当前shell仍无Docker CLI，未执行真实Compose配置展开、镜像构建/推送、数据库初始化/迁移/TLS握手、模型调用或容量/恢复演练。候选模板不等于生产验收通过；可信owner授权、严格角色分离、受控故障接管、模型unknown核对、完整生命周期及HA/SLO按手册列出的开发/验收边界后续实施。本轮未修改现行spec-v1或外部agent-service，未读取真实密钥，未开发/部署服务；编写阶段文件保留本地、未提交或推送。


### 37.1 Hindsight生产部署材料整体复核与Git交付

用户后继明确授权整体复核并行Hindsight生产Handbook、部署模板及索引/交接，确认后提交并推送，暂不修改服务代码。起点为 `main / ede50e0e79453d4c5f25b85e1e11918a0b6fae67`，继承第37节的12份文档/样例变更；此前Mem0补充已独立交付。本轮核固定Hindsight b92ceb1为干净checkout，现行spec-v1未改。

- 主审与三路独立只读复核覆盖PG扩展/动态DDL、双driver TLS/passfile、固定镜像、迁移与1+1→2+2、队列与worker恢复、容量/费用及索引交接。修正配置守卫只查宿主环境、遗漏.env内COMPOSE控制字段的问题；非秘密.env明确采用单行NAME=value语法，拒绝export前缀等绕过，私有runtime/migration的dotenv规则保持。
- 修正稳定ID重启后才核对收费的歧义：启动recover与领取并行，停止还会回交任务。模板worker改restart=no、API保留unless-stopped；核对未知模型结果应早于启动/释放，跨worker和同步API的严格unknown消费门禁仍待开发，关闭容器自动重启不冒充该保障。主手册、模板说明及已有能力/待开发表同步，并引用poller实际恢复/回交路径。增量经独立复核收口，未发现剩余提交阻断问题。
- 实际执行 `PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-production-doc-check.py`、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-production-static-check.py`、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-production-init-check.py`、`git diff --check`及spec-v1保护核对。Markdown链接/锚点、围栏/JSON、固定源码引用、变更文档shell/JavaScript/嵌入Python和5服务YAML静态检查通过；14个离线配置场景及5个初始化场景通过，均使用临时合成文件和替身Docker，不读取真实凭证或连接服务。拓扑图源码未改，沿用既有离线渲染并重新查看；临时检查器/图片不纳入Git。
- 已执行 `git -c http.proxy= -c https.proxy= fetch origin main`，提交前分叉为0/0。交付限定生产Handbook、5份production模板/说明、两份旧Handbook导航、研究、根README、docs索引与本文共12份文件；暂存后核完整文件集合、字节及空白，按授权正常提交并推送main，不强推，最终SHA与远端结果以实际Git及本轮回执核对。

第37节“编写阶段未提交”是材料整理快照，本小节记录后继复核和Git交付。当前shell无Docker CLI，未执行真实Compose展开、构建/部署、数据库迁移/TLS握手、模型、容量或恢复验收；本次仅交付候选文档和部署配置，没有修改服务代码或把静态检查升级为生产验收。


### 37.2 Hindsight生产部署材料再次复核与Git交付

用户再次要求整体复核生产Handbook、部署模板及相关文档，修正后提交并推送，仍不部署或开发服务。起点已为干净 `main / 2234661ffa6ba5268eefce12fc28d1ecfd5b6abf`，第37.1节材料此前已独立提交。工作期间出现第38节接入Handbook及两级索引/交接的并行补充，保留其工作区内容，不纳入本次生产部署复核提交。

- 主审及三路独立只读复核重新核对固定b92ceb1源码、正文、5份production文件与相关入口。补齐生产合成HTTP检查所需的同key curl.conf、0600权限及0700回执目录，引用单机请求时保留实际端点，不执行单机密钥初始化。修正非秘密路径预检与Compose dotenv解析不一致，五个路径键拒绝插值、引号、注释、转义和控制字符；私有环境文件仍保留Docker dotenv能力。
- 明确普通任务恢复与provider Batch跨worker扫描的差别；模板显式RETAIN_BATCH_ENABLED=false，复用库仍须只读筛查旧Batch任务，关闭开关不清已有metadata。补普通任务关闭也消耗恢复预算并可能failed、原版不自动拒绝重复worker ID及发布准入责任，未将这些运维前置冒充unknown消费门禁。补pg_dump不含集群角色/成员关系，owner/ACL及凭证另行恢复；研究中“两份Handbook”改为相关Handbook。修正增量经独立复核，未发现剩余文档提交阻断问题。
- 实际执行 `PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-production-review-check.py`、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-production-review-static.py`、`PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-production-review-init.py`、`git diff --check`及spec-v1保护核对。Markdown链接/锚点、围栏/JSON、固定源码路径、相关shell/JavaScript/嵌入Python和5服务YAML检查通过；18个离线配置场景、5个原初始化场景和3个合成HTTP准备场景通过。均使用临时合成文件和替身Docker，不读取真实凭证或连接服务；passfile UID仅在fixture元数据中映射。生产拓扑图源码未改，保留既有渲染证据；并行接入图不算本次交付。临时检查器不纳入Git。
- 已执行 `git -c http.proxy= -c https.proxy= fetch origin main`，本次核对分叉为0/0。提交限定生产Handbook、production README/Compose、专项研究文字及本文第37.2节，共5份文件；共享交接只暂存本节，保留第38节及其它接入/索引修改在工作区。暂存后核对发布版本的文件集合、内容、链接和空白，再按授权正常提交并推送main，不强推；最终SHA和远端同步以实际Git结果为准。

本次仅复核文档与候选配置；没有Docker CLI，未执行真实Compose展开、构建/部署、数据库/TLS/模型或恢复验收，未开发服务、修改外部agent-service或现行spec-v1合同。生产部署、中文质量、费用、容量/HA及完整生命周期仍按手册列出的边界实施和验收。


## 38 2026-11-18 Hindsight召回写入决策与AgentLoop接入补充

用户要求参考Mem0补充，将Hindsight recall/retain决策、规则与LLM分工、turn/step频率、AgentLoop时序和代码改造位置补入现有接入Handbook，并同步索引/交接，暂不修改代码。起点为干净 `main / 2234661ffa6ba5268eefce12fc28d1ecfd5b6abf`；只读核agent-service为干净6870e734、Hindsight为干净b92ceb1。未fetch/pull、启动服务或读取真实配置。

工作期间出现并行Hindsight生产手册、模板及研究修订，保留实际工作区内容，不计入本轮接入补充；共享索引/交接以最新文件追加，未覆盖并行材料。

- 扩充 [Hindsight接入Handbook第7节](handbooks/hindsight-agent-service-integration.md#7-路线b的待开发工作包)，同步根README及docs索引。明确宿主规则负责bank/授权、首次recall、来源准入和预算；主Agent受控工具补查；Hindsight抽取、归纳与reflect各有职责和费用。每turn持久初始决定，step/fallback复用，steer新item按需新revision及独立写任务。
- 补retain异步提交、原operation轮询、后台归纳和可选reflect的独立计数：3step示例为2次recall、1次retain提交及2次GET，共5次REST请求，不据此推算内部模型调用。原生提交后可靠建任务，初始快照冻结前不提交本轮retain；可能补查时保守延后，并覆盖同group镜像及派生。POC document过滤仅为返回后剔除，不冒充HTTP排除字段、完整支持闭包或授权。
- 新增Runtime时序图、固定源码改造表及以后验证项，衔接原5.3/5.4与工作包。图中服务端抽取和宿主轮询并行，Stop不承担可靠摄取；主体不明、失败、accepted/completed与自有Memory applied/barrier/清理分开。固定代码可保存原文及异步payload，即使零事实也不能宣称原话未存；不沿用官网“原文从不保存”的概述替代实现。
- 主审、两路源码/Host核查及独立成稿复核已收口，未发现剩余文档阻断。新增图已通过 `node /private/tmp/hindsight-integration-decisions-mermaid.cjs` 在临时独立无头浏览器中离线解析、渲染及查看，网络阻断、不用现有profile；原有图与示例代码保持。实际执行 `PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-integration-decisions-check.py`、`git diff --check`和spec-v1保护检查；4份相关Markdown的链接/锚点、围栏、38处固定源码引用及4段JavaScript/2段JSON检查通过。临时检查器及图片不纳入Git。

本轮仅修改接入Handbook、两级索引及本文4份Markdown，未修改代码、部署模板或现行spec-v1，也未部署或调用模型。补充编写阶段留在本地，未提交或推送；动态MemoryAdapter、队列及完整生命周期仍待实施，静态/图示检查不构成真实集成或质量、费用、恢复验收。


### 38.1 Hindsight接入补充整体复核与Git交付

用户后继明确授权整体复核本次Hindsight接入补充及两级索引、交接，确认后提交并推送，仍限文档。起点为 `main / 8a3be392d6ff09053c27d301988ba072d30e8a0f`；并行生产部署修订已在该提交独立交付，当前仅4份接入文档待提交。外仓重新核为干净6870e734，Hindsight固定b92ceb1源码工作区干净。

- 主审及两路独立只读复核覆盖规则/主Agent/抽取归纳与reflect分工、turn/step及steer/fallback、异步UUID/body冻结、完成语义、Host/Pi接点和现行合同。5次REST示例在一次首次recall、一次补查、一次单策略异步retain提交和两次操作GET前提下成立；不混算内部检索/模型、刷新、重试或后续归纳。
- 收紧“pending”措辞：工具收到operation引用后记录宿主本地待核对状态，不推断服务器仍为pending；对应完成证据与当前文档/召回可用性另核。completed不证明归纳/主题、Memory applied/barrier或消费者清理完成。文本、频率表和并行图同步；增量未改变原接口、示例JSON/JavaScript或现行spec-v1。
- 实际重跑 `PYTHONDONTWRITEBYTECODE=1 python3 /private/tmp/hindsight-integration-decisions-check.py`、`git diff --check`及spec-v1/部署模板保护核对。4份Markdown的链接/锚点、围栏、38处固定源码路径/行号、4段JavaScript和2段JSON检查通过；原有图保留。修订后的新图经 `node /private/tmp/hindsight-integration-decisions-mermaid.cjs` 用临时独立无头浏览器离线解析、渲染并查看，网络阻断、不使用现有profile；临时脚本和图片不纳入Git。
- 已执行 `git -c http.proxy= -c https.proxy= fetch origin main`，提交前分叉为0/0。交付限定Hindsight接入Handbook、根README、docs索引和本文4份Markdown；暂存后核对完整文件集合、字节与空白，按授权正常提交并推送main，不强推。最终SHA和远端同步以实际Git与本轮回执核对。

第38节“补充编写阶段未提交”是此前快照，本小节记录后继复核与Git交付。本轮未修改服务代码、部署样例、现行合同或外部agent-service，也未部署、运行产品测试或调用真实模型；动态接入、中文质量、费用、恢复及full_lifecycle仍待实施验收。

## 39 2026-11-18 换机上手流程核对

本轮更新了上手步骤、项目记忆和本地配置清单、可直接粘贴的首次接续 Prompt，并同步两级入口及根 `AGENTS.md`。实际执行 Git 工作区、分支、文件和忽略规则核对，使用 `git ls-remote --exit-code origin refs/heads/main` 确认 GitHub 提交，另查了相邻 agent-service 的固定版本和只读初始化入口。

实际通过 `git diff --check`、5 份改动文档的相对文件目标与代码围栏检查、克隆示例的 `sh -n` 检查，以及从本地 Git 仓库临时克隆后核对 SHA、交接入口、配置样例和 `.local/` 缺省状态。本次文档更新尚未提交或推送。当前 shell 无 Docker CLI，本轮仅做文档与环境核查，安装、服务启动和运行验收均未执行。

## 40 2026-11-18 STDD/SDD 接入

从 `main / 6f8ced0663bdf50db608b3a45cbe79ab3259eb00` 接入，保留已有未提交的交接文档修改与 `.agents/skills/init-stdd/`。使用本地 Python 3.12.16 和项目自带技能，选择 `team + codex`。预览列出 35 项新增、2 项保留。

- 默认沙盒限制写入 `.agents/skills/`。通过限定范围的 `--skills-only --agent codex` 安装 7 个配套技能，再用 `--profile team --agent codex` 完成其余 28 个文件的生成。重复预览无待新增文件。
- 从[项目入口](stdd/project.md)进入四个角色的协作模板和[首个变更草稿](../changes/001-first-slice/change.md)。现行合同统一在 [spec-v1](spec-v1/README.md)。04 的 D1「合同与基础来源」是候选，实施目标、范围及技术方案待确定。
- 实际执行 `git diff --check`、Markdown 导航及合同链接检查，并核对了合同、第三方手册和研究目录的 Git 差异。用 `python3 -B scripts/git_range.py HEAD~1 HEAD` 验证本地提交范围，在临时目录运行 `new_change.py` 验证七份变更文档生成及重复 ID 拒绝。默认 `check_traceability.py` 报告零项，因为它读取 `specs/**/spec.md` 格式。项目验收按 04 的场景与实际测试证据记录。

接入阶段完成时，协作配置和文档留在本地工作区。后续提交和复核见第 40.1 节。独立 MemoryService 的工程、运行命令与合同测试当时仍待建立。

### 40.1 2026-11-19 STDD/SDD 与换机交接复核

第 39–40 节的未提交状态是整理阶段快照。首次接入的 `init-stdd` 分发包、配套技能、协作骨架和换机交接文档随 `1c07eb15f7814742c8d03d621d243acd2910764a` 合入 `main`。该提交也是本次升级的项目基线。

- 接续 Prompt 的长短版补齐 STDD 入口，研发工作流记录脚手架的 Python 版本要求。根 README 的两处原电脑源码链接改指已核对的 agent-service 固定提交。换机时可从仓库中的项目入口和技能继续。
- 本地复核了 89 份交付文件。Markdown 仓内链接、标题锚点和代码围栏、Python 3.9 语法兼容检查、克隆示例的 `sh -n` 及 `git diff --check` 通过。已安装技能和脚本与分发包对应模板逐字节一致。
- 在临时目录验证 `spec`、`team + codex`、`demo` 生成和重跑、保留已有文件、变更文档生成及拒绝重复 ID。仅在教学示例目录执行 `make check`，4 个教学用例通过。MemoryService 的验收证据按 04 记录，D1 仍为待确认候选，服务验收待执行。
- 提交前执行 `git -c http.proxy= -c https.proxy= fetch --no-tags origin main`，基线相对远端分叉为 0/0。提交目标为 `origin/main`。

## 41 2026-11-19 STDD/SDD 升级

- 从干净的 `main / 1c07eb15f7814742c8d03d621d243acd2910764a` 开始。本地初始化分发包的 49 份文件与上游 `v1.2.1` 逐字节一致。采用上游 `v1.5.0 / db2909e66e5229b09d0f94313b9d7bda798f966e`。该分发包与本次查看的上游 `main / 31bcacffbe7b5f32282062aae4b6ac8ab6408afb` 及 GitHub 最新发布附件一致。 [上游发布](https://github.com/zhgqwx-del/stdd-sdd/releases/tag/v1.5.0)
- 使用新版 `init_stdd.py` 的 `--upgrade --from-bundle <旧版 ZIP> --dry-run` 预演，随后在临时副本实际升级 12 项。合并 `AGENTS.md`、`docs/engineering.md` 和 `docs/stdd/workflows.md` 中的 Git 同步与验收说明，同步仓库内的完整 `init-stdd/`，复核后以 `--record-version v1.5.0` 写入 [`.stdd-version`](../.stdd-version)。后续升级命令见[研发工作流](stdd/workflows.md#升级-stddsdd-工具)。
- 上游 `python3 -B -m unittest discover -s tests -v` 的 6 项升级测试及 `python3 -B scripts/check_init_stdd_release.py --tag v1.5.0` 通过。临时副本用 `new_change.py --roles --design` 验证七份文档生成、新验收字段及重复 ID 拒绝。
- 实际工作区复跑 `python3 -B .agents/skills/init-stdd/scripts/init_stdd.py . --upgrade --dry-run`，结果为 4 项保留、24 项一致。`git diff --check`、104 处本地 Markdown 链接、Python 3.9 语法和分发文件一致性检查通过。
- MemoryService 的现行合同与首个变更草稿沿用原文。D1 仍是待确认的候选，feature 开发暂缓。`check_traceability.py` 的默认格式检查报告零项，服务验收仍待执行。

### 41.1 2026-11-19 提交前复核

- 以包含本节的升级提交交接。提交前执行 `git -c http.proxy= -c https.proxy= fetch --no-tags origin refs/heads/main:refs/remotes/origin/main`。当时本地 `HEAD` 与 `origin/main` 均为 `1c07eb15f7814742c8d03d621d243acd2910764a`，分叉计数为 0/0，交付目标为 `origin/main`。
- 从项目基线恢复临时副本，用 `v1.2.1` ZIP 离线重走升级流程，再次核对 12 项自动更新与 3 份需合并文档。工作区升级预演再次得到 4 项保留、24 项一致。上游 6 项升级测试和发布包检查重跑通过。交接以及相关入口的 207 处仓内链接、标题锚点、Markdown 围栏、克隆示例语法和 `git diff --check` 通过。

## 42 2026-11-23 个人经验与行为、偏好规律核查

- 在干净的 `main / 5c62267` 上用 `git status --short --branch`、`git rev-parse --short HEAD`、`git ls-files` 和 `rg` 核对合同、交付文件和首个变更。独立服务仍处于设计阶段，运行与真实效果验收待执行。 [首个变更验收记录](../changes/001-first-slice/verification.md)
- 首发 A 覆盖用户自述经验、明确偏好及相关证据召回。G07 验证有时间依据的同现回顾，G13/G15 的固定变体验证单轮要求、长期偏好及其变更。多源归纳属 C 扩展，可沿用 `derived_insight` 及精确来源依赖。若立项，仍须定义观察窗口、覆盖和独立事件口径，并补充规律发现、误归纳及来源失效的验收。正式次数和趋势由产品工具提供。 [发布范围](spec-v1/README.md#3-首发切片与后置能力) · [04 固定变体](spec-v1/04-evaluation-and-acceptance.md#55-记忆触发偏好与事件身份的固定变体) · [01 证据依赖](spec-v1/01-data-model.md#52-evidence_dependency发布和回溯的基础)
- 续问方案调整时，用 `rg` 和 `nl` 核对注册 schema、记忆修订、来源槽和扩展发布规则。建议先试点用户主动发起的单主题回顾，读取授权时间窗内的独立事件，列明支持、反例与覆盖缺口，和普通历史召回对照。若进一步持久化，补稳定的规律身份、新反例触发复核以及单条规律的用户停用语义，复用现有版本、授权与失效规则。这是待评审建议，实施和效果验收待开展。

## 43 2026-11-23 C 阶段单主题回顾草案

- 用户确认先起草主动发起的单主题回顾。按 STDD 起草 [002-single-topic-review](../changes/002-single-topic-review/change.md)。试点提议为本人「出门准备与漏带物品」，覆盖已摄取来源的有界取证、支持与反例、再次回顾及失效后清理。窗口参数、受控枚举协议及效果门槛待评审。
- 本地 `main` 与本地跟踪 `origin/main` 基线为 `5c62267dc725ab8fec0ccf8dd86d57ebbf858412`，已有第 42 节未提交记录保留。实际执行变更脚手架、草案追踪与链接检查、`git diff --check` 及现行合同比对。6 条需求、9 个待验场景和 83 个草案内仓内链接通过静态检查。独立服务仍处规格阶段，实际开发、功能验收、中文效果和成本待执行。 [检查记录](../changes/002-single-topic-review/verification.md)

### 43.1 2026-11-23 整体评审修订

- 在同一本地 SHA 上评审 002 的工作区草案。补齐逐项判读和反例、未决冲突、窗口边缘取证、同键重试与新准备的区别、逐动作阻断和宿主发送门禁。保留 14 日默认、28 日上限为待校准建议，分开验证盲评收益、分层质量、失效及资源。 [整体评审](../changes/002-single-topic-review/change.md#本轮整体评审)
- 重新执行草案追踪、链接检查、`git diff --check` 和现行合同比对。6 条需求、9 个待验场景、86 处仓内链接和 40 个现行场景映射通过静态检查。离线核对夏令时窗口及合成事件计数。试点样本、私有取证协议、预算及发布门槛待确认。独立服务开发、运行验收和真实中文效果仍待执行。 [检查记录](../changes/002-single-topic-review/verification.md)

### 43.2 2026-11-23 试点设计收敛

- 用户确认 002 默认 14 日、最多 28 个已结束本地自然日。补齐内部准备和分页协议 v1、同一 operation 的候选与正文、模型、时间及并发上限，以及正确归纳、正确降级和整体效用的初始门槛。Host 接入实现方案实施前确认。窗口可回答率、资源消耗、样本量及分层门槛用授权开发样本验证，封存前冻结。 [决策及待试点验证项](../changes/002-single-topic-review/change.md#决策及待试点验证项)
- 本地 `main / 5c62267dc725ab8fec0ccf8dd86d57ebbf858412` 上实际重跑追踪、链接、草案数值一致性、`git diff --check` 和现行合同比对。6 条需求、9 个待验场景、100 处仓内链接和 40 个现行场景映射通过静态检查。服务开发、运行验收及效果实测待执行。 [检查记录](../changes/002-single-topic-review/verification.md)

### 43.3 2026-11-23 试点样本与定标方案

- 按用户要求补齐 [002 验收计划](../changes/002-single-topic-review/test-plan.md)，明确授权入组及冻结前缀、主样本和压力样本、证据双标及分层、按 owner 隔离开发与封存、撤权退出和备用队列。新增用开发集估计封存规模、P95 和单请求及整轮费用线的方法。实际取样、阈值冻结和评测须在获得相应授权与预算后执行。
- 本地仍为 `main / 5c62267dc725ab8fec0ccf8dd86d57ebbf858412`。实际重跑草案追踪和链接检查、`python3 -B scripts/check_traceability.py`、`git diff --check` 和现行合同比对。6 条需求、9 个场景、103 处仓内链接、40 个现行场景映射通过。用 `python3 -B -` 离线核对计划章节、原门槛引用和示例算术。本轮仅更新验收计划及交接，未采集样本或运行服务、模型及费用验收。

### 43.4 2026-11-23 设计阶段收尾

- 002 作为 C 阶段设计基线留在 [在途变更目录](../changes/002-single-topic-review/change.md)。收尾复核补清来源覆盖缺口分层与运行截断诊断、封存 P95 通过条件。实施、样本采集、运行及实证门槛仍待后续。现行合同与 001 切片沿用原版本。
- 提交目标为 `origin/main`。用明确 refspec 刷新目标后，远端跟踪引用与本地设计基线同为 `5c62267dc725ab8fec0ccf8dd86d57ebbf858412`，分叉计数 0/0。重跑草案追踪、链接和空白检查、仓库追踪及合同范围检查。设计交付提交以包含本节的 Git 历史为准。 [最终文档复核](../changes/002-single-topic-review/verification.md#运行记录)

## 44 2026-11-27 Agent Dreaming 调研

- 在干净的本地 `main / be6acd0d981ce805101269e6ca2983b071f1e4a0` 上通过 `git status --short --branch`、`git rev-parse HEAD` 和服务目录检查确认当前实现。新增[调研报告](../research/agent-memory-dreaming-survey.md)，用公开资料核对十个原生、托管或明确发布的实现，并补了相邻流程与插件的对照。
- 调研对应 C 阶段的有界取证、派生复核、审计与成本。002 继续作为用户发起的单主题回顾草案。Dreaming 调度和启用策略尚未立项。报告记录了源码版本和资料缺口，外部系统部署、付费调用及效果实测均待独立验证。
- 通过 `git diff --check`、`git diff --exit-code -- docs/spec-v1 changes src apps` 和 `python3 -B -` 的文档检查，核对空白、范围、十项主案例、仓内链接及 Mermaid 围栏。
- 2026-11-28 提交前用 `git fetch origin refs/heads/main:refs/remotes/origin/main` 刷新目标。`origin/main` 与本地提交基线同为 `be6acd0d981ce805101269e6ca2983b071f1e4a0`，分叉计数 0/0。复核补充了 Honcho v3.7.0 的保留策略、ReMe 的重扫窗口和 Hindsight 的后台归纳条件，并复跑文档范围、链接及空白检查。交付内容见包含本记录的本地 `main` 提交。

## 45 2026-11-28 Hindsight 多用户与 bank 调研

- 通过 `git status --short --branch` 和 `git rev-parse HEAD` 核对干净的起点 `main / d6f82d86e6e0f2e982ff3c227130e9c17e1bc513`。用 `rg` 核对部署与接入手册及现行合同，通过官方文档和固定上游 `b92ceb1` 的认证、召回及 bank 列表源码确认行为。 [调研报告 §5.1](../research/hindsight-design-review.md#51-多用户与-memory-bank)
- 本仓自托管模板的共享 key 进入单一 schema，可由可信后端为不同 owner 选择各自的 bank。需要独立 schema 时，可采用租户扩展。Cloud 的 bank 范围 key 可授权一个或多个 bank。点滴接入仍需依据身份、grant、域及陈述对象控制读写和交付。
- 用 `git diff --check` 和 `python3 -B -` 核对文档范围、引用与仓内锚点。证据为静态核查。部署后的跨用户拒绝、同用户跨会话复用和共享权限撤回待用隔离环境验证。

### 45.1 Bank 容量与 API 路由复核

- 继续在 `main / d6f82d8` 工作区核对固定版配置、引擎、REST 路由以及上游公开测试，保留第 45 节已有改动。共享 `memory_units` 的默认每 bank 三个局部向量索引存在规划和对象锁瓶颈。正阈值可将小 bank 留在 B-tree 加精确向量计算的路径。正阈值下十万至百万 bank 的混合流量、删除、worker 恢复和成本待隔离压测。 [容量对照与验证维度](../research/hindsight-design-review.md#52-bank-数量表索引与容量)
- 后端可以从可信 owner 本地解析 `bank_id` 后直接调用 retain、recall 或 reflect。首次写入可以建 bank，未创建时的读取按 `404` 处理。通过 `git diff --check` 和 `python3 -B -` 核对新增文档链接、空白和容量估算。 [调用与冷启动约定](../research/hindsight-design-review.md#53-多用户-api-与-bank_id-路由)

### 45.2 内置 MCP 与外部 Agent 连接

- 按 Hindsight 1.2.1 官方文档、固定版默认及认证源码复核。API 服务内置 HTTP MCP，支持的外部 Agent 可连接可达的单 bank URL 并提交授权凭证。通过 `rg` 核对单机模板的本机绑定和 `recall` 工具限制，以及生产模板的显式禁用设置。通过 `git diff --check` 和 `python3 -B -` 核对文档引用。后续实际开放时验证客户端握手、工具权限和网关路由。 [接入手册 §8](handbooks/hindsight-agent-service-integration.md#8-路线c的mcp与sdk边界)

### 45.3 Retain 到 observation 的时序

- 在 `main / d6f82d8` 核对 Hindsight 固定版事实写入后的归纳入队、worker 轮询配置、归纳决策及 Operations 文档。单机和生产模板的 observations 与自动归纳都默认关闭。使用 `git diff --check` 和 `python3 -B -` 核对文档。需要延迟基线时，按源 fact ID 分别测事实可读及 observation 可读，两者的端到端耗时待隔离测量。 [专项调研 §2.1](../research/hindsight-design-review.md#21-retain-到-observation-的时序)

## 46 2026-11-29 Hermes Agent 的 Hindsight 写入范围

- 在 `main / d6f82d8` 用 `git status --short --branch`、`git rev-parse HEAD` 和 `rg` 核对起点，保留第 45 节已有工作区改动。复核 Hermes 官方目录固定的插件 `2.0.0 / 0aca9f80e`、turn 同步和 Hindsight 1.2.1 的追加处理。自动写入默认提交本轮用户输入、助手最终回复和精简工具调用，服务端按会话文档累积。旧服务兼容模式提交当前实例缓冲的多轮。显式工具和压缩检查点有各自的写入入口。 [专项调研 §5.4](../research/hindsight-design-review.md#54-hermes-agent-自动写入的上下文范围)
- 用 `git diff --check` 和 `python3 -B -` 核对空白、文档锚点及固定源码链接格式。证据来自公开源码的静态核查。Hermes 与部署实例之间的实际请求和中文跨轮抽取效果待隔离验证。

## 47 2026-11-29 Hindsight Retain API 的会话输入

- 在 `main / d6f82d8` 复核 1.2 开发指南、官方聊天指南与 1.2.1 请求模型和追加实现。官方建议一段会话使用一个稳定文档 ID。完整快照可 `replace`，实时增量可 `append`。文本会话数组序列化后放入 `content`，工具调用与结果按来源标注后可作为正文。 [专项调研 §5.5](../research/hindsight-design-review.md#55-hindsight-retain-api-的会话与工具内容)
- 用 `git diff --check` 和 `python3 -B -` 核对交接与合同锚点、合成 REST 报文中的两层 JSON，并以 1.2.1 的纯函数离线验证追加消息数组的合并。实际 HTTP 写入及中文跨轮抽取效果待隔离验证。

## 48 2026-11-29 Hermes 到 Hindsight 的写入调用链

- 在 `main / d6f82d8` 复核 Hermes 目录插件 2.0.0、Python SDK 1.2.1 和服务路由。`retain` 对应 `POST …/memories`，`append` 是请求 item 的文档更新字段。自动写入与显式工具均经 `aretain_batch`，自动追加会话文档，显式工具通常创建独立文档。 [专项调研 §5.6](../research/hindsight-design-review.md#56-hermes-写入调用链与-http-路由)
- 用 `python3 -B -` 执行固定源码摘录和传输替身，验证逐轮追加、两轮一批、旧服务覆盖、原文禁存降级和显式工具五条请求路径。复查交接锚点及 `git diff --check`。实际部署和模型抽取仍待隔离验证。

### 48.1 GitHub 文档交付

- 使用 `git fetch origin refs/heads/main:refs/remotes/origin/main` 刷新交付目标 `origin/main`，确认本地基线与远端均为 `d6f82d86e6e0f2e982ff3c227130e9c17e1bc513`，分叉 0/0。交付包括 Hindsight 调研、接入手册、生产部署手册和交接说明。接入手册第 4 节增加写入路由、追加字段和调研入口。 [接入手册 §4](handbooks/hindsight-agent-service-integration.md#4-http调用基线)
- 提交前执行 `git diff --check`、`git diff --exit-code -- docs/spec-v1 changes src apps` 和 `python3 -B scripts/check_traceability.py`。另用 `python3 -B -` 核对四份文档的 21 处新增仓内链接或锚点和三段 JSON，复跑五条 Hermes 离线请求路径。服务联调、跨轮抽取与容量实测见前述未完项。
