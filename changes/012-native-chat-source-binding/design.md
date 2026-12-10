# 原生聊天来源的可信绑定和重投设计

## 注册与请求

在隔离 PostgreSQL 测试库执行迁移 006。Memory 默认关闭实验写入，通过 `MEMORY_ENABLE_NATIVE_CHAT=1` 显式启用。监听地址为 `127.0.0.1`，服务会拒绝在 `NODE_ENV=production` 启用。

运维在测试库创建具备 `source.write`、专用 `conversation.input` 域及测试本人实体权限的 `trusted_adapter` grant。再登记现有 grant 和本机源命名空间，参数取可信宿主的固定配置。

```sql
INSERT INTO native_chat_registrations (tenant_id, owner_id, grant_id, source_system_id, entity_id)
VALUES ('local-tenant', 'local-owner', 'local-chat-writer', 'local-chat', 'local-self');
```

原生客户端使用 `POST /v1/sources:upsert`，携带 `Idempotency-Key`、`X-Diandi-Expected-Tenant` 和 `X-Diandi-Expected-Owner`。服务同时比对凭证的租户与 owner、注册中的本人实体和 `origin_ref.source_system_id`。请求为 `sync`、`user_input`、`user_reported`、`active` 和唯一域 `conversation.input`。固定 `origin_revision=1` 与 `expected_source_version=0`，正文使用单个 `content.text`。在可信宿主已持久化 `source_id`、`source_group_id` 和 `caller_revision_key` 后发送。

## 绑定与重放

同一 owner 的写入使用现有事务锁。来源、首个 revision、收据、请求键和原生身份绑定一起提交。唯一原生键由 tenant、owner、系统、会话和消息组成。重投使用最初的请求键和完整请求，应用成功后的回执丢失可在现有 30 天幂等窗口内查回原 operation。同一计划使用新请求键仍须核对已绑定 revision 的请求指纹。已过期的原键停止自动投递，超窗对账需另行处理。正文或元数据异动返回冲突，稳定 origin 变更 source 或 group 返回 `ORIGIN_ALREADY_BOUND`。受信注册和当前撤权检查先于重放；已知擦除标记阻止重投。

本机运维夹具可以只读核对数据库中的原文。Memory 的证据、上下文和事实 HTTP 接口拒绝原生正文。原生会话级删除、宿主副本清理和基于旧备份的控制日志恢复留待后续闭环。

[两仓计划](../../../../../tasks/DIANDI-011/plan.md)
