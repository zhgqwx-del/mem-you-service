# 本机 PostgreSQL 单库恢复

在首份受保护备份前启用 `MEMORY_ENABLE_NATIVE_CHAT=1` 与 `MEMORY_ENABLE_NATIVE_CHAT_DERIVATION=1`。为 `MEMORY_CONTROL_LEDGER_DIR` 和 `MEMORY_NATIVE_RECOVERY_LEDGER_DIR` 提供 PostgreSQL 之外的两个私有绝对路径，目录权限为 `0700`，由服务用户持有。服务会将原生恢复日志身份绑定到数据库。已有派生且缺少独立记录的历史库无法追溯建立证明。

1. 停止旧 Memory 及普通写入，保留当前 Agent MySQL 和两个独立目录。恢复期间同一对目录只由恢复 Memory 实例使用。运行 `node scripts/native-chat-recovery-checkpoints.ts /path/to/control /path/to/native-recovery`，固定输出的两份最新摘要。该命令只读独立日志。
2. 只恢复 Memory 的 PostgreSQL 快照。以 `MEMORY_RECOVERY_MODE=1` 启动 Memory，将摘要分别传入 `MEMORY_RECOVERY_JOURNAL_CHECKPOINT_SHA256` 和 `MEMORY_RECOVERY_NATIVE_CHECKPOINT_SHA256`。恢复期间普通读取关闭。
3. 用当前 MySQL 和原 Memory 环回地址启动 Runner，设置 `RUNNER_DIANDI_NATIVE_RECOVERY_CHECKPOINT` 为同一个原生摘要。Runner 重投原字节和幂等键，Memory 等待全部有效派生追平。
4. 启动完成后核对新版、v1 返回 409 及受控会话不可见。恢复失败时保留快照、MySQL 和独立记录，修正证明或缺失输入后重新启动恢复。

两个独立目录须保持最新且连续。摘要确认实际读取的日志与恢复记录一致。回滚后的 PostgreSQL 无法证明独立日志的最新状态。重放保留来源版本和操作 ID，恢复数据库重新签发本地可见性令牌。 [联合验收](../../../../../tasks/DIANDI-015/verification.json)
