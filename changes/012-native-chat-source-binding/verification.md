# 真实验收

在 DIANDI-011 Memory 工作树候选上通过 `node node_modules/typescript/bin/tsc --noEmit`、`git diff --check` 及本变更 Markdown 链接检查。另以 `NODE_ENV=production` 直接调用 `startMemoryServer`，观察到开启原生写入时在访问数据库和监听端口前拒绝启动。

[Mono 验收](../../../../../tasks/DIANDI-011/verification.json) 包含已验证的候选，运行命令及结果。
