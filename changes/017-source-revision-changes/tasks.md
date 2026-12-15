# 实施方案

已按用户本轮确认的 [共同验收](../../../../../tasks/DIANDI-019/task.md) 开发。

- `T-01` 在 `src/import.ts、src/lifecycle-consumers.ts、db/migrations/011*` 补齐 [REQ-M019-001](spec.md)。
- `T-02` 执行 [AC-M019-001](test-plan.md) 的真实定向与跨仓检查。
- `T-03` 绑定实际工作树并汇总证据，归档入口见 [联合交接](../../../../../tasks/DIANDI-019/delivery.md)。

有序来源操作与现有删除撤权控制在事件中分别引用各自原 operation 闭包。升级时先部署兼容 Agent，随后迁移与启用 Memory。
