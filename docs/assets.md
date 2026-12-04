# 图标与标识来源

## 当前界面标识

正式标识是用户确认的 T 与 `>_` 组合：短顶横直接连接提示符，右下为小长圆点。源文件为 `ui/assets/logo.svg`，本次通过几何路径绘制，不再使用 Lucide 的 Terminal 作为品牌标识。侧栏与官网页眉、页脚和 favicon 共用同一个 SVG 源文件，浅色界面为蓝色，深色侧栏使用白色。

功能图标继续使用 Lucide。其许可文件采用 ISC，并对部分继承自 Feather 的图标保留 MIT 声明。项目在生成资源时复制 `LUCIDE-LICENSE`，同时在根目录第三方声明中保留原文，并将这些文件纳入打包范围。

项目自制标识随仓库采用 MIT 许可，不暗示任何第三方背书。本次绘制及用户选定不构成商标注册或近似标识审查。

## 其他资源

- 功能图标：Lucide，保留完整许可。
- 终端展示：xterm.js 和 addon-fit，保留 MIT 许可。
- 字体：系统字体栈，没有随仓库复制商业字体文件。
- 页面布局及边框：仓库中的 HTML/CSS。
- 文档截图：`npm run docs:screenshots` 从隔离的真实应用生成中英文主机与 VPN 截图，保存于 `docs/images/`，使用 `example.com` 域名下的虚构连接资料，没有建立真实连接，经过查看；其余测试截图默认写入忽略目录。
- 帮助中心演示图：`npm run docs:manual` 从隔离的真实应用生成锁定首次设置、主机表单、SFTP 操作记录、转发表单、命令片段、资源备份、修改口令及密保重设图片，存于 `docs/images/manual/`；SFTP 和资源备份另含英文截图。仅使用临时本机 SSH/SFTP 服务和演示文件，在临时目录完成上传、压缩、解压和删除，不使用用户服务器或私人数据，不连接实际 VPN 或启动转发监听。

## 桌面应用图标

应用图标采用蓝色圆角方形与白色标识，保留外侧透明留白。`scripts/build-icons.cjs` 从正式 SVG 自动生成 `ui/assets/app-icon.svg`、1024px PNG、256px 窗口 PNG、Windows ICO 和 macOS ICNS。无需安装外部图形工具，生成使用项目已有的 Electron 渲染器；在带桌面会话的环境运行 `npm run build:icons`。生成文件随仓库保存，普通网站构建及安装包构建不需要重新绘图。

macOS 打包指定 `ui/assets/icon.icns`；Windows 主程序指定 `ui/assets/icon.ico`，启用图标及版本资源写入，但保持不签名。NSIS 安装与卸载图标指定同一 ICO；免安装版沿用 Windows 图标。运行时窗口、开发环境 Dock 以及关于窗口也使用生成资源。网页构建将同一源 SVG 复制为 favicon 和品牌标识，并保留第三方声明。
