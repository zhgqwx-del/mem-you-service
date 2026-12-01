# RecordService 与 Memory 验收记录

需求方于 2026-11-30 确认本地三服务切片。受测 HEAD 为 `ff0c0b1a9ac4636f33ed78f6ed7a59032098f835`，实现和用例在 `codex/diandi-002` 工作树。联合回执绑定两仓实际受测内容。 [Mono 实施范围](../../../../../tasks/DIANDI-002/plan.md#确认记录) · [联合验收及回执](../../../../../tasks/DIANDI-002/verification.json)

| 场景 | 结果及观察 |
| --- | --- |
| AC-RECORD-FEEDBACK-001 | 通过。提交和按原键、operation ID、record ID 查回同一正式回执及记录。正式记录、回执、Outbox 各新增一条。 |
| AC-RECORD-FEEDBACK-002 | 通过。真实 router POST 前原回执已可独立查询。并发和精确重试复用一次派发、回执和结果。改意图或改负载返回冲突，另一合成用户无法回读。FakeVendor 不可重试错误对应同一正式回执。 |
| AC-RECORD-FEEDBACK-003 | 通过。Memory 停机期间可保存、回读与反馈。恢复后读到相同 Outbox 事件和 Memory operation，`accepted` 时未填 `applied_at`，`applied` 后事件只产生一条来源修订。 |

PostgreSQL 17.12 上执行 `pnpm run typecheck`、`pnpm run test:record:unit`（4 项）、`pnpm run test:record:contract`（4 项）及 `pnpm run test:contract`（16 项），均退出 0。额外用 001 版本创建已有正式记录的库，迁移 002 两次，确认原回执、Outbox 及 001 运行时检查可用。

测试先行时新场景因产品编排模块缺失退出 1。第一次真实执行在 Agent items 读取阶段超时，按公开响应结构修正后重跑通过。 [复跑与应用角色](../../../../../tasks/DIANDI-002/plan.md#复跑)

## Chat H5 后续切片

AC-RECORD-FEEDBACK-004 至 006 通过。H5 通过签名身份调用可选的饮水反馈路由，另一个合成用户查不到原操作。默认仅保存，明确反馈成功和失败各绑定一个 turn。丢客户端响应后以原键查回并精确重试，保留原回执。H5 用例共保留三笔正式记录，Outbox 均应用。 [联合证据](../../../../../tasks/DIANDI-002/verification.json)

## 人工验收及收尾基线

2026-11-30，需求方亲自确认 Chat H5 仅保存、按需反馈及刷新恢复符合预期。试用服务和专用中间件随后停止。收尾刷新 `origin/main` 至 `ff0c0b1a9ac4636f33ed78f6ed7a59032098f835`，提交前 HEAD 与目标相同。GitHub CI 的实际结果及所用候选在 Mono 交付记录中登记。
