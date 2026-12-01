# DIANDI-002 RecordService 保存、反馈与 Memory 应用

- 变更 ID `003-record-feedback-integration`
- 需求负责人待分配，实施方案已获需求方确认。 [Mono 规格](../../../../../tasks/DIANDI-002/task.md)
- 开发分支 `codex/diandi-002`，基线 `ff0c0b1a9ac4636f33ed78f6ed7a59032098f835`。2026-11-30 通过 Mono 查询到该 SHA 为 GitHub `origin` 的 `refs/heads/main`。
- 合入目标 `main`。准备 PR 时刷新目标，根据提交关系同步，复跑受影响的检查。 [Git 约定](../../docs/stdd/git-workflow.md)

## 目标与范围

在产品侧接上真实 RecordService 与 Agent 反馈，以同一正式记录追踪真实 Outbox 和 Memory 应用。正式记录及回执由 RecordService 持有，Memory 依独立授权和有序导入合同持有正式来源镜像。可信编排落在独立产品应用内。 [增量规格](spec.md) · [实施方案](tasks.md)

## 关联讨论与依赖

沿用 DIANDI-001 产品签发、回执、Outbox 与独立授权的取舍。Memory 验收参照现行 04 的 A02、C04、C19 的适用断言。本切片覆盖 Mono AC01–AC03，D2 历史召回独立推进。 [既有产品设计](../001-first-slice/record-service-design.md) · [Memory 验收合同](../../docs/spec-v1/04-evaluation-and-acceptance.md) · [Mono 计划及确认记录](../../../../../tasks/DIANDI-002/plan.md)
