# 中文饮水证据召回验收计划

[AC-MEM-RECALL-001](spec.md#ac-mem-recall-001) 使用隔离本机环境和合成数据。test/d4/quality.test.ts 复跑原封存集，test/contract 验证真实 HTTP 与生命周期，test/d4/recovery.test.ts 运行独立 PostgreSQL 冷备份。

[复跑命令](../../../../../tasks/DIANDI-006/plan.md)
