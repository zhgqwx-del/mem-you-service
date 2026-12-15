# D4 PostgreSQL 删前备份恢复

验收入口为 `D4_POSTGRES_BIN=<PostgreSQL 17 bin 绝对路径> node --test test/d4/recovery.test.ts`。测试使用本次独占的隔离的临时 PostgreSQL 数据目录、不同回环端口、单独的控制日志目录和最小权限 Memory 运行身份。该命令会自行启动并停止数据库，无需为它提供业务 DSN。

## 恢复顺序

1. 源实例的 Memory 已绑定独立控制日志后，停止来源写入和 PostgreSQL，复制完整冷数据目录。校验恢复副本的文件数、字节数和文件清单 SHA-256。
2. 从独立运维记录取得最新日志的身份与检查点。检查点按 `controlJournalCheckpoint(journal.identity, await journal.intents())` 计算，绑定日志身份和按序内容。在 `MEMORY_CONTROL_LEDGER_DIR` 之外独立保管最新校验点，恢复时从该已核实记录取值。
3. 令 `MEMORY_RECOVERY_MODE=1`，并设置 `MEMORY_RECOVERY_JOURNAL_CHECKPOINT_SHA256` 为已核实的十六进制值。Memory 在开放 HTTP 之前使用该值验证同身份日志的完整内容，再向 PostgreSQL 重放控制意图。演练还在关闭 HTTP 时执行 PostgreSQL schema 的 `REINDEX`。
4. 读取已擦除来源和使用被撤销令牌的请求必须先通过拒绝断言。确认受保护外的来源和流连续水位，再以原有序事件补齐差值，核对旧擦除事件精确重放保持抑制。

运维检查点对应当前独立控制日志的确定切面。常规服务启动适用于未恢复的原有集群，旧备份按照显式恢复流程开放。该检查点验证绑定内容，最新性由独立的运维记录提供。测试覆盖缺少检查点、同身份旧日志加删前旧备份，以及配备最新日志和检查点的成功恢复。

演练从停止源 PostgreSQL 的备份点到模拟故障点计量恢复点暴露时间，并统计第一次恢复读取前后需重送的普通有序事件。恢复时间由校验与复制、PostgreSQL 启动、控制重放、索引重建及 HTTP 和流验真构成。独立记录删除与撤权是否回退。该结果适用于此本机夹具，容量负载、跨故障域备份和生产演练分别取证。
