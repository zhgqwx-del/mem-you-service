# 同代检索规范

### REQ-MEM-INDEX-001

从当前有效的饮水来源头建立同一代词法与向量投影。完整验证后原子发布。上下文与消费包校验须尊重活动代、当前来源版本及授权。

### AC-MEM-INDEX-001

关联 [REQ-MEM-INDEX-001](#req-mem-index-001)。真实 PostgreSQL 重建、故障中断重试、冷备恢复、增量更正及删除和撤权以后，按既有 HTTP 契约核对有无正文、版本及代标识。 [联合验收](../../../../../tasks/DIANDI-016/verification.json)
