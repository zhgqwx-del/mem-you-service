# 饮水记忆删除、撤权和宿主恢复

- 变更 ID `005-hydration-lifecycle`，关联 [Mono DIANDI-004](../../../../../tasks/DIANDI-004/task.md)。
- 2026-12-09 需求方确认先完成 DIANDI-003 本地交接，再实施本机 D3。
- 工作分支 `codex/diandi-004`，基线为 DIANDI-003 本地交接提交 `c31cd36c4a15681005b6074dde49b6719fd8b90f`。

本次覆盖已登记本人正式饮水来源的记忆侧擦除、撤销单个 reader grant、无正文变更投递、持久宿主清理确认和本机重启恢复。RecordService 继续按正式账本和原操作键提供记录、回执及 Outbox。历史反馈只持久保留引用，正文经 Agent 在线校验后读取。

新版本先执行 Memory 数据库兼容迁移，再为本机实例配置独立持久控制日志、预登记的控制凭据和清理凭据。旧路径由已有 DIANDI-002 与 DIANDI-003 定向回归覆盖。

[行为规格](spec.md) · [测试计划](test-plan.md) · [现行 Memory 合同](../../docs/spec-v1/02-api-contract.md)
