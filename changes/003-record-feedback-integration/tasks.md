# RecordService 侧实施方案

需求方于 2026-11-30 在 Mono 会话确认范围。在 `apps/record-service` 的产品侧实现可复用编排，固定显式反馈意图及执行绑定。沿用现有正式保存 HTTP 及 Outbox。复用当前测试签发、分库角色和 Memory HTTP 的应用暂停能力。 [Mono 方案](../../../../../tasks/DIANDI-002/plan.md) · [现有契约夹具](../../apps/record-service/test/fixture.ts)

- [x] 先准备 AC-RECORD-FEEDBACK-001 至 003 的跨仓用例，检查基线差异。
- [x] 接真实 RecordService 和 Agent HTTP，按正式回执关联反馈。在真实 Memory 恢复时核对同一事件的 `accepted` 和 `applied`。
- [x] 复跑跨仓命令和受影响的本仓定向检查，记录实际受测版本。

[实际验收](verification.md)

## Chat H5 后续切片

- [x] 接通本机 H5 代理的保存、反馈及只读恢复。
- [x] 用同一命令验证默认保存、反馈失败隔离、响应丢失与精确重放。 [实测](verification.md)
