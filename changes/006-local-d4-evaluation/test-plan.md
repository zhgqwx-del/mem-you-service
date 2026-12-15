# 本机复跑

- 中文评测 `node --test test/d4/quality.test.ts`。
- P0 规模本机容量 `node test/d4/capacity.ts`，默认 300 秒预热、600 秒正式阶段、100 次应用冷读。
- PostgreSQL 备份 `D4_POSTGRES_BIN=/abs/postgres17/bin node --test test/d4/recovery.test.ts`。

前两项使用独占回环 `MEMORY_TEST_DATABASE_URL`。容量正式窗口不并行执行其他测试。 [Mono 计划](../../../../../tasks/DIANDI-005/plan.md)
