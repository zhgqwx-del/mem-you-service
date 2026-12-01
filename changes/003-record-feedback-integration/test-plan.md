# RecordService 与 Memory 验收计划

| 场景 | 测试证据 |
| --- | --- |
| AC-RECORD-FEEDBACK-001 | 真实提交及独立回读，条目、回执、事件各一且零反馈派发。 |
| AC-RECORD-FEEDBACK-002 | 首次 turn POST 前的原回执，精确重试的回执和反馈绑定，FakeVendor 失败后的正式记录与回执回读。 |
| AC-RECORD-FEEDBACK-003 | 真正断连，原事件重投，`accepted/applied` 的独立 HTTP 状态，Outbox 行上的 `memory_operation_id/applied_at` 和唯一来源修订。 |

隔离 PostgreSQL 17，产品和 Memory 分库分角色，自建合成账号、流和最小授权。仓内检查使用 `pnpm run typecheck`、`pnpm run test:record:unit`、`pnpm run test:record:contract` 及受影响的 Memory HTTP 契约。 [联合环境与操作](../../../../../tasks/DIANDI-002/plan.md#首个实施切片)

## Chat H5

`pnpm run test:diandi-002` 覆盖浏览器脚本 4 项及真实服务纵向 2 项，映射 Mono AC01–AC06。只读刷新和明确重试由实际浏览器脚本断言，真实 H5 代理另经可信产品路由核对正式回执和原反馈绑定。
