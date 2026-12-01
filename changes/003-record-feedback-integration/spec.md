# RecordService 保存、反馈与 Memory 应用规范

### REQ-RECORD-FEEDBACK-001

可信产品编排依据已验证身份和本次反馈意图保存 300 mL 饮水记录。明确请求反馈时取得 `committed` 回执后派发 Agent，精确重试关联同一回执与反馈绑定。

### REQ-RECORD-FEEDBACK-002

正式保存及查询可在 Memory 离线时完成。Outbox 重投沿用原流、事件和负载，确认对应 Memory operation 为 `applied` 后才填 `applied_at`。

### AC-RECORD-FEEDBACK-001

关联 [REQ-RECORD-FEEDBACK-001](#req-record-feedback-001)，对应 Mono AC01。

合成本人提交已确认的 300 mL 饮水记录，意图为仅保存。按原操作键、operation ID 和 record ID 查询，得到同一 `committed` 回执及正式记录。记录、回执、Outbox 各新增一条，反馈派发为零。

### AC-RECORD-FEEDBACK-002

关联 [REQ-RECORD-FEEDBACK-001](#req-record-feedback-001)，对应 Mono AC02。

明确请求反馈，正式回执可在派发前查回。精确重试得到相同回执及相同 turn 绑定和状态。另以独立操作注入 FakeVendor 失败，其正式条目与回执仍可查回。

### AC-RECORD-FEEDBACK-003

关联 [REQ-RECORD-FEEDBACK-002](#req-record-feedback-002)，对应 Mono AC03。

AC-RECORD-FEEDBACK-002 成功分支的同一笔记录在 Memory 离线时保存并可查。恢复接收后，核对原 Outbox 的事件 ID、序号、哈希与正式记录版本。真实 `accepted` 时记录 Memory operation ID 且 `applied_at` 为空。确认同一 operation 为 `applied`，核对该行标记完成及只应用一次。

### REQ-RECORD-FEEDBACK-003

启用 RecordService 饮水反馈路由后，持经信任发行器签名的合成账号可提交本人饮水、按原操作键回读及精确重放。提交使用既有产品编排，主体来自服务端校验。

### AC-RECORD-FEEDBACK-004

关联 [REQ-RECORD-FEEDBACK-003](#req-record-feedback-003)，对应 Mono AC04。代理确定的本人可得到同一记录及回执，其他合成身份不可查该操作。

### AC-RECORD-FEEDBACK-005

关联 [REQ-RECORD-FEEDBACK-003](#req-record-feedback-003)，对应 Mono AC05。仅明确请求才派发，成功和失败各绑定一次 turn，正式记录不受反馈结果影响。

### AC-RECORD-FEEDBACK-006

关联 [REQ-RECORD-FEEDBACK-003](#req-record-feedback-003)，对应 Mono AC06。首次响应丢失后可按原操作回读，精确重放复用同一回执与反馈结果，原键改负载冲突。
