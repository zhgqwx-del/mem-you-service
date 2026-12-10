# 正式来源更正的消费者失效通知

- 变更 ID `017-source-revision-changes`
- 负责人为点滴需求方
- 用户本轮已确认并发传播、清理和重启验收。 [共同需求](../../../../../tasks/DIANDI-019/task.md)

## 目标及现行合同

按 Memory API §13 将有序导入产生的新版正式记录通知已有受保护证据包且依赖被替代版本的本机消费者。 [仓内规格](spec.md) · [验收](verification.md)

## 开发与交付基线

任务分支 `codex/diandi-019`，实际本机提交 `94dac8519e69603f6f4a4be35a65e728c8b8c712`。合入目标沿用本机记录的 `origin/main`。有序来源操作与现有删除撤权控制在事件中分别引用各自原 operation 闭包。升级时先部署兼容 Agent，随后迁移与启用 Memory。
