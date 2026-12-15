# 饮水历史问项签名验收计划

[AC-REC-ANSWER-002](spec.md#ac-rec-answer-002) 由签名发送测试核对普通反馈、既有历史查询、带问项的历史查询及原问题载荷边界。

```sh
node --test apps/record-service/test/feedback-agent.test.ts apps/record-service/test/history-answer.test.ts
```

跨仓 H5 与生命周期验收使用隔离本机数据库和既有受控 Agent。 [跨仓复跑](../../../../../tasks/DIANDI-009/plan.md)
