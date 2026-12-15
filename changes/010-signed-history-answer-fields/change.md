# 饮水历史问项签名与生命周期验证

需求负责人为点滴需求方。范围和判据见 [DIANDI-009](../../../../../tasks/DIANDI-009/task.md)。

分支为 `codex/diandi-009`，开工基线为 DIANDI-008 本地提交 `2b02255b39412be1c29dfad872b96679261bdc94`，合入目标沿用 `origin/main`。

RecordService 将识别出的历史问项放入经签名的检索描述。Agent 依据已授权证据判断可答性。正式回执继续独立于历史结果，历史反馈回读仍经过消费和生命周期验证。 [现有时序与恢复合同](../../docs/spec-v1/03-agent-sequences-and-recovery.md)

[签名兼容与部署](design.md)
