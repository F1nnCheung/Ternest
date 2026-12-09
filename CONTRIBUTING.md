# 参与 Ternest

欢迎提交问题、改进文档和贡献代码。项目仓库为 <https://github.com/F1nnCheung/Ternest>。

## 开发环境

使用 Node.js 24 LTS 和 npm，在 Windows、macOS 或具有系统密钥环的 Linux 图形桌面上运行：

```sh
npm ci
node node_modules/electron/install.js
npm start
```

若禁用了全部安装脚本，额外运行 `node scripts/vendor.cjs` 生成本地终端资源和图标。为避免影响已有连接资料，开发时可使用绝对路径指定独立配置目录：`npm start -- --data-dir=/absolute/path/to/test-profile`。Windows 请使用对应的绝对路径。

## 提交问题

提供系统、应用版本、复现步骤、预期与实际行为；日志和截图必须脱敏。不要上传主机密码、私钥、访问令牌、保险库或含个人资料的配置目录。漏洞报告请先阅读 [SECURITY.md](SECURITY.md)。

## 提交改动

保持变更集中，延续现有原生 JavaScript/CommonJS、两空格缩进和无前端打包器的结构。行为变更应补充有意义的测试，文档与行为保持一致。

```sh
npm run check
npm run check:release
npm test
```

界面、SSH、文件传输、目录联动或本机终端变更，还应运行 README 中对应的桌面测试。测试使用临时服务和隔离配置目录，需要桌面会话及本机临时端口权限。说明测试平台和未验证的部分。

提交 PR 即表示你有权贡献这些内容，并同意贡献内容按项目 MIT 许可证发布。不得提交未经授权的第三方代码或资源；引入依赖或素材时说明来源、许可证并更新第三方声明。AI 辅助生成的内容同样需要检查来源、正确性和安全性。

## 发布版本

每次正式 Release 必须同步更新中英文 README、官网介绍及使用文档，并提供同版本 macOS、Windows 和 Linux 安装包及统一 SHA-256 校验清单。缺少某个平台时保留为草稿，不自动缩小发布范围。完整要求见 [发布流程](docs/releasing.md)。

请保持讨论友好，就具体问题提供可复现的证据，尊重贡献者的时间。
