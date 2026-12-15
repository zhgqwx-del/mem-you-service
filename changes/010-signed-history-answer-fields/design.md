# 签名兼容与部署顺序

RecordService 从原历史问题识别固定枚举，按 `occurred_at`、`amount_ml` 的顺序选择问项。只有识别出窄问才在 `historyQuery.answerFields` 中发送非空数组。原问题仍用签名描述转发给既有检索链路。该描述和面向模型的固定答复字段分属不同载荷。

签名继续使用 UTF-8 JSON 元组与 HMAC-SHA256。元组前缀按租户、拥有者、会话、反馈操作键、主体、来源和来源组排序。兼容形式如下。

| 请求 | 签名元组前缀之后的字段 |
| --- | --- |
| 普通反馈 | 无后缀 |
| 有查询且无问项 | `[text, timeBasis]` |
| 有查询且有问项 | `[text, timeBasis, answerFields]`，最后一项为数组 |

部署顺序为先升级消费侧 Agent，再升级签名发送侧 RecordService。新 Agent 支持上表三种签名。回退时先回退 RecordService，随后才可回退 Agent。两个旧格式继续按原元组字节验签。

Agent 在既有 bundle 消费和交付门禁之后处理证据不足的本地回复。RecordService 使用原反馈引用状态回读，删除、撤权和重启适用既有恢复约定。 [现有 C14/C15/C17 生命周期判据](../../docs/spec-v1/04-evaluation-and-acceptance.md#5-服务与接入合同验收矩阵)
