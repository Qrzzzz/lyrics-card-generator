# 工程校验与输出治理

[文档索引](./README.md) · [CI 与发布门禁职责](./testing/ci-gates.md)

## 验证范围

`npm test` 使用真实请求对象检查跨站请求和超大载荷的拒绝行为。网络测试用固定 DNS 结果、模拟传输和回环服务检查内网访问、重定向及凭据保护。历史和偏好测试使用临时目录，验证损坏数据恢复和写入失败后的原始数据。

打包程序的导入、恢复和导出由 `npm run desktop:smoke` 验收。修改测试时，优先检查用户保存、恢复或导出的内容，以及未授权操作是否被阻止。

## 构建产物和依赖

`node scripts/list-output-cleanup.mjs` 列出本地输出清理候选。清理前核对路径并保留验收证据。

生产依赖豁免以 `security/npm-audit-exceptions.json` 为准，实时检查见[依赖审计策略](./security/dependency-advisory-policy.md)。
