# RecordService 本机历史反馈接线

DIANDI-003 沿用饮水反馈路由及已签名并核对过的本人账户。仅保存将反馈意图持久记录为 `requested=false`，直接返回原正式回执。请求反馈时，编排先保存并绑定正式回执，再按本次 `record_id`、可信主体和版本读取当前 Outbox 来源坐标。已有来源事件继续由原 Worker 投递。

本机显式启用时，在私有 `RECORD_FEEDBACK_CONFIG` 增加 `historySigningKey`，使用与 Agent runner 相同的 32 字节密钥，以 64 个小写十六进制字符编码。此配置仅在开发环境接受回环 Agent origin。配置按既有方式保存在各自的受保护进程环境中。产品 API 运行角色在既有授权外需要以下列级查询权。

```sql
GRANT SELECT (record_id, tenant_id, owner_id, document)
ON record_data.record_outbox TO record_api;
```

在实际安装中使用相应 schema 和既有 API 运行角色。启动时核对列权限。产品不访问 Memory 授权令牌。可信转交的 HMAC 绑定租户、本人账户、已建会话、反馈幂等键、实体和当次来源坐标。历史反馈成功后仅将 `history_reference` 与实际 item ID 存入原反馈绑定。后续回读仅在同一受保护 item 可由 Agent 重新核对时返回正文，正式回执保持独立查询。

仓内 `AC-RECORD-901` 使用本机受控 Agent 传输，核对当前事件引用的签名、历史正文未进入产品持久缓存，以及再次回读的校验和拒绝。真实 Agent、Memory 与 FakeVendor 的验收归 [Mono DIANDI-003](../../../../../tasks/DIANDI-003/verification.json)。
