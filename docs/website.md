# 产品介绍与下载网站

网站源码位于 `website/`，包含产品首页、下载页和帮助中心。首页使用明亮底色、大号等宽 Ternest 字标、蓝色光标与真实软件截图；下载页展示 macOS、Windows、Linux 三张系统卡片，点击后再选择版本和安装包类型。

## 构建与预览

```sh
npm run build:site
python3 -m http.server 4173 --bind 127.0.0.1 --directory artifacts/site
```

Windows 可将第二行的 `python3` 换成 `py`。访问 `http://127.0.0.1:4173/`；下载页为 `downloads.html`。构建只使用 Node.js 标准库，不需要安装网站框架。输出位于忽略目录 `artifacts/site/`，包含截图、项目许可及第三方声明，可部署到普通静态托管服务。不要把本地 `dist/` 构建目录作为网站上传。

## 版本与下载链接

页面通过公开 GitHub API 读取 `F1nnCheung/Ternest` 仓库的正式 Release，排除草稿和预发布版本。首页、下载卡片和历史列表均使用同一个下载弹窗，默认最新版本，Mac 可选 Apple Silicon / Intel，Windows 可选安装版 / 免安装版，Linux 可选 AppImage / Debian 包。弹窗显示文件名和大小；未上传的类型禁用，切换版本立即清除旧下载地址。弹窗中可继续加载更早版本，失败可重试；历史列表保留相同入口。支持键盘选择、Escape 关闭和焦点返回。

下载链接仅接受本仓库 GitHub Release 的附件地址；页面不会拼出并不存在的文件地址，也不会展示其他来源的附件。版本名和远端字段作为文本处理，不执行发布说明中的 HTML。读取失败时显示 GitHub 发布页入口和重试按钮。

网站读取 GitHub 的公开正式 Release；首个正式版本为 `v1.0.0`。在 GitHub 发布 `.dmg`、`.exe`、`.AppImage`、`.deb` 附件后，网站刷新即可显示下载链接，无需修改页面。本地 `dist/` 内的文件不会自动公开。发布时同时附上 `SHA256SUMS.txt` 及更新说明；页面中的“发布说明”入口可用于查阅校验值。当前文件名识别规则与桌面打包配置一致：macOS 的 ARM 包名称包含 `arm64`；Windows 安装版名称包含 `Setup`；Linux 按扩展名识别包格式。

v1.0.3 更新产品首页的 VPN 终端行为、SFTP 归档取消和阶段进度、已有主机分组选择说明，并补齐 Mac 和 Linux 下载入口。Linux 卡片说明 x64、AppImage 与 Debian 包，弹窗说明系统密钥环要求与 VPN 平台限制。旧版本未提供的类型继续显示缺失状态，不生成虚构下载链接。

安装包统一采用 `Ternest-版本号-系统-架构` 命名，例如 `Ternest-1.0.0-macOS-x64.dmg`（Intel）、`Ternest-1.0.0-macOS-arm64.dmg`（Apple Silicon）。Windows 进一步区分 `Ternest-1.0.0-Windows-x64-Setup.exe`（安装版）和 `Ternest-1.0.0-Windows-x64-Portable.exe`（免安装版）。以后版本与架构由构建配置自动填入。

## GitHub Pages 部署

1. 将网站源码及工作流推送到仓库。
2. 在仓库 Settings → Pages 中将 Source 设为 GitHub Actions。
3. 将相关文件推送到 `main` 后自动运行 `Deploy product website`，也可在 Actions 中手动触发。

工作流为 `.github/workflows/site.yml`，监听 `main` 分支的网站源码、品牌资源、文档截图、构建脚本、README、许可证及工作流本身的变更。构建任务在 Node.js 24 环境执行 `node scripts/build-site.cjs`，上传静态站点附件；部署任务依赖构建成功，通过 `actions/deploy-pages` 发布。只有部署任务拥有 Pages 写入和 OIDC 权限。手动入口保留，可在初次设置 Pages 后直接运行。

## 图文帮助中心

使用说明以 Markdown 保存在 `docs/help/`，由 `scripts/build-help.cjs` 在网站构建时生成 `help/*.html`。首页与下载页提供“手册”入口；用户在本站直接阅读章节、图片和常见问题，不跳转 GitHub 源码目录。桌面提供章节侧栏与本页目录，手机提供可展开章节目录；每页底部包含上一篇和下一篇。

页面上的手册版本由 `package.json` 读取，随版本更新。帮助首页及首次使用章节说明源码版本和各平台安装包的差异；VPN、文件管理、主机和常见问题章节同步 v1.0.3 操作方式。

当前支持标题、段落、粗体、行内代码、链接、图片、简单有序/无序列表、引用及代码块；源文件内的章节 `.md` 链接转为 `.html`，图片复制到网站资源目录。原始 HTML 被转义，非预期链接或越界图片让构建失败。构建仍只使用 Node.js 标准库，不依赖浏览器临时转换或外部文档服务。新增章节时同步维护构建脚本中的目录与说明。

演示图通过 `npm run docs:manual` 在隔离的真实应用中生成，仅连接临时本机 SSH/SFTP 服务，使用虚构主机和演示文件。图片位于 `docs/images/manual/`，与首页及既有主机/VPN 图片一起构建；不执行真实 VPN 授权或开启转发监听。手册和图片只进入网站，桌面打包白名单不包含文档、网站、脚本或测试目录。

未配置自定义域名时，预期地址为 `https://f1nncheung.github.io/Ternest/`；是否上线以工作流输出为准。工作流不会创建 Release 或上传本地安装包。本地编辑尚未推送时，不会触发远端部署。

## 验证

```sh
npm run test:site
```

桌面测试使用隔离的 Electron 窗口和本机临时服务器，验证 1440px 与 390px 布局、图片与本地链接、公开版本为空、缺少芯片版本、Windows 两类下载、历史分页、非本仓库附件拒绝、网络错误重试以及键盘跳过导航。Release 响应由测试提供，不上传或下载真实安装包。检查截图位于 `artifacts/site-review/`。

网站截图与中文 README 共用 `docs/images/hosts.png`，通过 `npm run docs:screenshots` 更新。独立英文 README 使用相应英文截图，两个 README 顶部提供语言切换。截图域名为 `example.com`，不包含真实用户连接。浏览器会直接请求 GitHub 公开 API；网站不设置账号、统计脚本或浏览器持久化存储。
