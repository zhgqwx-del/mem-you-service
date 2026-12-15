# 授权历史饮水反馈

- 变更 ID `004-authorized-hydration-history`，关联 Mono DIANDI-003。
- 需求方于 2026-12-09 确认本机并行方案以及四条联合验收。
- 工作分支 `codex/diandi-003`，基线为同日核对的 GitHub `main` 提交 `59b8b9634f4f1ef0f6b240b3e4859f1971ec816a`。

RecordService 在正式回执后为明确请求的反馈签发来源描述。Memory 对已应用的本人饮水证据准备并校验版本包。兼容旧的反馈配置、饮水保存以及已有 Outbox。新增迁移先于启用本机历史反馈配置。

[行为规格](spec.md) · [测试计划](test-plan.md) · [RecordService 接线](record-service.md) · [现行 Memory 合同](../../docs/spec-v1/README.md)
