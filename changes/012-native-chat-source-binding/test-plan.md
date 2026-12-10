# 定向与联合验收

- `test/contract/native-chat.test.ts` 使用 PostgreSQL 17 的隔离 schema 和真实 Memory HTTP 子进程。覆盖默认关闭、来源注册与作用域、重复身份和内容冲突、原生取证隔离、事务提交前和提交后故障、撤权及重启、已知擦除标记。映射 [C02、A11 和 §10 在线摄取](../../docs/spec-v1/04-evaluation-and-acceptance.md) 中适用的本机子项。
- 用合成账号及 FakeVendor 走两仓联测。独立核对稳定输入日志、原生来源和收据，再回归正式饮水与体重。 [本机复跑](../../../../../tasks/DIANDI-011/plan.md)
