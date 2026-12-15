# 本机验收

| 检查 | 命令与前提 |
| --- | --- |
| 类型检查 | `pnpm run typecheck` |
| Memory 合同 | `pnpm run test:contract`，设置独占 `MEMORY_TEST_DATABASE_URL` |
| RecordService 模块和 HTTP | `pnpm run test:record:unit`，再在独占 PostgreSQL 17 上使用 `pnpm run test:record:contract` 与历史反馈场景 `node --test --test-name-pattern=AC-RECORD-901 apps/record-service/test/contract.test.ts` |
| 联合验收 | 在相邻 Agent 工作树执行 `pnpm run test:diandi-003`，沿用 DIANDI-002 本机回环 MySQL、Redis、PostgreSQL 和合成签名发行者 |

Memory 测试覆盖本人及错主体、幂等、已更正来源的旧版本拒绝；产品测试覆盖历史请求签名、无模型仅保存和重新核验正文。联合回执检查实际 FakeVendor 模型请求。
