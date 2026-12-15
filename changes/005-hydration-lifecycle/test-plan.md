# 本机测试计划

| 验收 | 本机执行与证据 |
| --- | --- |
| Memory HTTP | 在专用 PostgreSQL 17 上执行 `pnpm run test:contract`。`lifecycle.test.ts` 核对擦除、重复导入、撤权、独立清理凭据及内容清理。 |
| RecordService | 执行 `pnpm run typecheck`、`pnpm run test:record:unit` 及隔离数据库上的 `pnpm run test:record:contract`。 |
| AC01–AC04 | 从相邻 Agent 工作树运行 `pnpm run test:diandi-004`。RecordService 子场景检查正式回执和 Outbox、Memory 对两账户的实际权限和持久正文、三次 FakeVendor 请求及连续清理回执。 |
| 既有流程 | 同一隔离环境复跑 `pnpm run test:diandi-002` 和 `pnpm run test:diandi-003`，覆盖原饮水与历史反馈。 |

联合验收绑定两仓受测版本，数据库凭据由隔离实例注入。Memory、RecordService 和 Agent 的进程停止、启动及确认中断通过真实夹具执行。 [Mono 实施与复跑](../../../../../tasks/DIANDI-004/plan.md)
