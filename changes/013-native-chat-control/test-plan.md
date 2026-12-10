# 核验计划

真实 API 和数据库核对控制前备份、冷启动、回执与旧内容拦截。 [Mono 判据](../../../../../tasks/DIANDI-012/task.md)

- `node --test test/contract/native-chat.test.ts` 用 PostgreSQL 17 与本机 Memory 子进程验证独立授权、持久日志故障、原文清理、旧来源重投、陌生消息首次提交、恢复删除清单分页及跨账号隔离。
- `node --test test/contract/*.test.ts` 与 RecordService 合同复验饮水、体重及已有生命周期。
- 配合 Agent 和真实旧库恢复夹具核对原请求未投递计数及恢复后的源状态。 [联合验收记录](../../../../../tasks/DIANDI-012/verification.json)
