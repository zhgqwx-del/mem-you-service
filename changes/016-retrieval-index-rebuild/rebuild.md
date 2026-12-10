# 本机离线重建

先完成 Memory 010 迁移并保留独立控制日志。用有迁移及投影表权限的本机操作角色配置 `MEMORY_DATABASE_URL`、`MEMORY_DB_SCHEMA` 和 `MEMORY_CONTROL_LEDGER_DIR`。停止同一数据库的 Memory 实例，再执行 `node scripts/rebuild-retrieval-index.ts`，保留输出的 `generationId`、投影数和摘要。

以 `MEMORY_ENABLE_RETRIEVAL_INDEX=1` 启动 Memory。首次构建缺失或中途中止时，上下文准备和包校验返回 503。修正原因并重新离线构建。正常写入同步更新同代投影，擦除清除投影正文和向量。

恢复旧 PostgreSQL 时，以 `MEMORY_RECOVERY_MODE=1` 和最新 `MEMORY_RECOVERY_JOURNAL_CHECKPOINT_SHA256` 执行同一离线重建。补齐已知有序流缺口后才能发布。用原恢复配置启动，并填写本次输出的 `MEMORY_RECOVERY_RETRIEVAL_GENERATION`。独立日志和期望新代应保存在备份之外。若同时启用原生更正恢复，还须满足 DIANDI-015 的独立证明。 [原生更正恢复](../015-native-chat-recovery/recovery.md)
