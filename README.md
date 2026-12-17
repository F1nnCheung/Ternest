<p align="center"><img src="ui/assets/logo.svg" width="72" height="72" alt="Ternest Logo"></p>

# Ternest

**简体中文** · [English](README.en.md)

连接自己的服务器，资料留在自己手中。

Ternest 是本地优先的 SSH 与 SFTP 桌面工作台，将远程终端、本机终端、文件传输、端口转发和 VPN 配置管理放在一起。连接资料保存在自己的加密保险库中，无需注册项目账号。

[产品介绍网站](https://f1nncheung.github.io/Ternest/) · [图文使用手册](https://f1nncheung.github.io/Ternest/help/) · [版本与下载](https://github.com/F1nnCheung/Ternest/releases) · [更新记录](CHANGELOG.md) · [问题反馈](https://github.com/F1nnCheung/Ternest/issues)

![Ternest 中文主机管理界面](docs/images/hosts.png)

截图由当前应用生成，使用虚构的 `example.com` 连接资料，不包含真实主机或凭据。

## 功能

| 功能 | 支持范围 |
| --- | --- |
| SSH 与本机终端 | 多会话页签；密码、私钥和 SSH Agent 认证；服务器指纹核对；本机终端字体、字号及交互设置 |
| 双栏 SFTP | 本机与服务器并排浏览；搜索、隐藏项、多选、拖拽和递归传输；远程重命名及递归删除；压缩解压与操作记录 |
| 目录联动 | 同一 SSH 会话切换终端与 SFTP 时跟随当前目录；支持远程 Bash、Zsh、Fish |
| TCP 端口转发 | 本地及远程转发；规则保存与管理；监听地址限制在回环地址 |
| 密钥与命令片段 | 私钥导入、公钥指纹、关联主机；保存及编辑多行命令，插入终端前确认 |
| VPN | 导入或手动录入 `.ovpn`（TUN）与 WireGuard 配置；可选加密保存账号密码；连接及断开 |
| 本地加密与资源备份 | 加密保险库、按频率自动备份及手动导出，新电脑恢复后可独立选择是否开启锁定 |
| 外观与锁定 | 中文/英文、浅色/深色/跟随系统；手动锁定、系统锁屏与空闲自动锁定 |

## 安装与下载

当前版本：**v1.0.3**，提供 macOS、Windows 和 Linux 安装包。

| 系统与芯片 | 安装包名称 |
| --- | --- |
| macOS Intel（x64） | [Ternest-1.0.3-macOS-x64.dmg](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.3/Ternest-1.0.3-macOS-x64.dmg) |
| macOS Apple Silicon（M 系列，arm64） | [Ternest-1.0.3-macOS-arm64.dmg](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.3/Ternest-1.0.3-macOS-arm64.dmg) |
| Windows x64 安装版 | [Ternest-1.0.3-Windows-x64-Setup.exe](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.3/Ternest-1.0.3-Windows-x64-Setup.exe) |
| Windows x64 免安装版 | [Ternest-1.0.3-Windows-x64-Portable.exe](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.3/Ternest-1.0.3-Windows-x64-Portable.exe) |
| Linux x64 AppImage | [Ternest-1.0.3-Linux-x64.AppImage](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.3/Ternest-1.0.3-Linux-x64.AppImage) |
| Linux x64 Debian / Ubuntu | [Ternest-1.0.3-Linux-x64.deb](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.3/Ternest-1.0.3-Linux-x64.deb) |

从 [最新正式版本](https://github.com/F1nnCheung/Ternest/releases/latest) 下载安装包，历史版本见 [GitHub Releases](https://github.com/F1nnCheung/Ternest/releases)。可下载同页的 `SHA256SUMS.txt` 核对文件完整性。主仓库不提交安装包。

macOS：打开 DMG，将应用拖入“应用程序”。当前安装包采用 ad-hoc 签名，尚未经过 Apple Developer ID 签名与公证，系统可能提示无法验证开发者。确认下载来源及校验值后，可在“系统设置 → 隐私与安全性”中允许打开；“应用已损坏”提示应先检查文件完整性，不能与开发者验证提示等同处理。

Windows：`Setup.exe` 提供安装向导，`Portable.exe` 可直接运行；当前包未进行代码签名。Apple Silicon 与 Windows 的实际运行验证范围见 [验证说明](docs/verification.md)。

Linux：提供 x64 AppImage 和 Debian 包，需要图形桌面及可用的系统密钥环（GNOME Secret Service 或 KWallet）。AppImage 赋予执行权限后运行，需 FUSE 2 支持；Debian/Ubuntu 可使用 `sudo apt install ./Ternest-1.0.3-Linux-x64.deb`。系统安全存储不可用时，应用拒绝以明文方式保存自动解锁凭据。Linux 暂不支持 VPN 连接。

## v1.0.4 候选版：连接恢复与文件传输（未发布）

SSH 网络故障后保留页签并在 60 秒内尝试自动重连，源和目标未变化的 SFTP 文件、文件夹校验后自动续传。超时关闭页签、取消未完成操作，之后联网不自动恢复；主动退出或手动关闭立即结束。终端命令和其他文件操作不自动重放，已完成的更改不回滚。锁定撤销重连；离线时远端临时内容可能需手动清理。此行为尚未发布，旧本地安装包也不包含。详见[会话恢复](docs/help/hosts.md)。

SSH 终端支持服务器端 lrzsz 的 `rz` 上传与 `sz` 下载；文件和文件夹也可拖入终端，直接通过 SFTP 上传至终端当前目录，无目录确认弹窗；同名文件和文件夹仍弹出冲突处理选项。三种操作均在终端下方显示进度和结果记录，并与 SFTP 页面共用；面板最多展示最新 3 条的高度，向下滚动可查看更早记录。服务器需自行提供 lrzsz；ZMODEM 仅支持普通文件，单文件小于 4 GiB，不支持协议续传。详见[终端使用说明](docs/help/hosts.md)。此功能尚未发布，公开下载仍为 v1.0.3。

候选版还改进了文件夹上传、递归删除及取消响应；同名文件夹支持替换或合并，目标变化时重新确认。修复 macOS VPN 管理员密码按 Enter 提交及 OpenVPN 等待凭据时无法断开的问题。详细变化、六包计划和验证限制见 [v1.0.4 候选发布说明](docs/releases/1.0.4.md)。

2026-12-17 原生候选已在对应目标系统完成六包构建，核对源码、版本、架构、完整性及统一校验清单；两种 macOS 架构的自动回归和包内 SFTP 恢复、Intel 映像内 Vim 布局、Windows 原生 CI 及 Linux 包内原生 Shell 检查通过。此前 Windows 安装/免安装启动、OpenVPN/DNS、卸载和真实网卡恢复，以及 Linux 容器 GUI/真实 GNOME 密钥环结果，保留各自旧候选范围。Apple Silicon 用户实机验收已豁免；Linux 正常桌面默认沙箱/FUSE 和 Windows WireGuard 真实连接暂缓。详细范围见[候选发布说明](docs/releases/1.0.4.md)，自动测试不代表全部平台实机验收通过。

## 开始使用

v1.0.4 开发版在未手动选择语言时跟随系统：中文环境使用中文，其他环境默认英文；Linux 优先读取 `LC_ALL`、`LC_MESSAGES`、`LANG`。可在“设置 → 外观 → 语言”手动选择，选择仅保存在本机并优先于系统语言。当前公开 v1.0.3 仍需手动切换英文。

1. 首次启动直接进入主机列表。工作台锁定默认关闭；需要时在设置开启，并设置至少 **6 个字符**的解锁口令及密保。
2. 新建主机，填写地址、端口、用户名及认证方式。主机密码可不保存，在连接时输入。
3. 连接前与服务器管理员核对 SHA-256 指纹；已保存指纹变化时，应用阻止连接。
4. 在同一会话内切换终端与 SFTP。终端忙碌或有未提交输入时，目录联动等待命令提示符恢复。
5. 需要备份时开启自动备份并设置独立的备份加密口令；换电脑时先选择 `.ternest` 备份文件再输入口令，在空保险库中恢复，不继承原电脑的锁定和密保。

资源备份只保存加密配置，SFTP 传输文件不会进入备份。每次生成独立快照，保留此前备份，不读取或合并目录中的文件。请定期另存到其他设备。

备份和锁定开关默认均关闭。开启备份后才显示加密口令、频率、目录、状态和导出；默认在系统文档目录自动创建 `Ternest`。选择含 `.ternest` 文件的备份目录时会询问是否恢复，不会自动导入。开启锁定后才显示口令、密保、自动锁定时间和右上角锁定按钮，系统锁屏才锁定；关闭后保留原口令和密保，再次开启直接沿用。Windows 卸载清理配置；macOS 请使用应用内“卸载并清除本机资料”，单纯拖进废纸篓不清理配置。独立备份文件保留。

## v1.0.3 授权终端与操作进度

- VPN 连接或重连时自动展开授权终端并保持展开；连接成功后自动收起，状态卡片继续显示。
- 连接失败后保留状态卡片、展开的终端和历史输出，便于排查；正常断开后隐藏卡片。
- SFTP 压缩、解压支持取消，操作记录显示保存结果和清理进度；优化结果发布和临时文件清理的并发处理。
- 新建、编辑主机可选择已有分组，也可手动填写新分组。

详细变化见 [v1.0.3 发布说明](docs/releases/1.0.3.md)，连接状态说明见 [VPN 使用手册](https://f1nncheung.github.io/Ternest/help/vpn.html)。

## v1.0.2 文件管理与备份

- SFTP 支持删除非空文件夹、有限并发上传、服务器端压缩解压；只调用服务器已有工具，不在服务器安装组件。Windows ZIP 属性兼容，拒绝越界路径、链接和同名覆盖。
- 上传、下载、删除和压缩解压统一放在底部操作记录；切换到终端后继续显示未完成传输。
- 解锁口令和备份加密口令分别设置。密保答案只需非空；修改解锁口令时可从当前口令下方的“忘记口令？”进入密保重设。关闭锁定保留原设置，再次开启沿用。
- 设置和工具栏菜单顺序为外观、本机终端、锁定工作台、资源备份、关于 Ternest。

![SFTP 的上传、解压和删除结果集中在底部操作记录](docs/images/manual/sftp.png)

![资源备份的开关、备份加密口令、频率和状态](docs/images/manual/sync.png)

详细步骤见[文件管理手册](https://f1nncheung.github.io/Ternest/help/files.html)和[资源备份与锁定手册](https://f1nncheung.github.io/Ternest/help/backup-sync.html)。

## VPN 支持

![Ternest 中文 VPN 配置管理界面](docs/images/vpn.png)

截图展示配置管理，未发起真实 VPN 连接。支持范围按协议及配置格式判断，不按服务商品牌承诺兼容。

| 协议 | 已实现 | 前提与限制 |
| --- | --- | --- |
| `.ovpn`（TUN） | 内嵌证书的单文件配置；UDP/TCP；账号或客户端证书认证；手动字段及完整配置录入 | macOS/Windows 需独立安装兼容连接引擎，Windows 还需驱动；macOS 暂不自动配置该协议的 DNS |
| WireGuard `.conf` | 标准 Interface/Peer、多 Peer、IPv4/IPv6、路由、IP 形式的 DNS、预共享密钥与保活 | macOS 需 `wg-quick`、`wg`、`wireguard-go` 和新版 Bash；Windows 需对应隧道服务程序及驱动 |
| IKEv2/IPsec、企业专用登录、组网服务账号直连 | 未实现 | 不能只输入这些服务的账号直接连接 |

服务商需允许导出兼容配置。Ternest 不提供 VPN 账号、服务器或捆绑引擎，每次只启用一条隧道。支持说明及引擎检测在 VPN 页面中展示。

macOS 连接时通过应用弹框输入本机管理员密码，仅用于当前授权，不保存，也不提供 Touch ID；Windows 使用系统 UAC。预留的 macOS 系统组件默认关闭，正式签名、公证及实机验证后才可显式启用，见 [组件说明](docs/mac-vpn-helper.md)。

VPN 密码仅在勾选“保存密码”时加密存入保险库并包含在此后的备份中；未保存的密码在锁定或退出后清除。WireGuard 的“隧道已启用”只表示本机配置成功，不代表远端握手完成。没有断线防泄漏功能；脚本、插件、外部凭据文件等不受支持。用户已确认当前 macOS 密码框 Enter 的管理员授权与 VPN 连接正常；其他 VPN 协议、平台及路由/DNS 组合未作完整端到端验证，具体范围见[验证说明](docs/verification.md)。

## 数据与安全

- 保险库使用 **AES-256-GCM**。开启锁定时，解锁口令通过 scrypt 派生密钥；关闭锁定时，由系统安全存储保护解密凭据。备份加密口令独立派生密钥，不明文保存口令。项目尚未经过独立安全审计。
- 锁定隐藏界面、清除保险库解密密钥并禁止新输入和文件操作，已有会话、转发、VPN 和已开始的传输继续运行。锁定不等于断开连接。
- 加密备份使用 `.ternest` 扩展名；升级前导出备份，旧备份仍可用于恢复资料。
- 默认数据位于系统应用数据目录下的 `Ternest` 文件夹。可用 `--data-dir` 指定其他绝对路径。
- 本机操作使用当前系统用户权限；不能防护已被控制的操作系统或解锁中的进程。修改或恢复解锁口令不影响其他设备及已有备份，密保不进入备份。修改数据加密密码后，新备份使用新密码，旧备份仍需旧密码，不会被自动撤销。没有远程擦除功能。

详见 [安全说明](SECURITY.md)、[数据与隐私](PRIVACY.md) 和 [验证记录](docs/verification.md)。

## 从源码运行

需要 Node.js 24 LTS、npm，以及 Windows、macOS 或具备系统密钥环的 Linux 图形桌面会话。

```sh
git clone https://github.com/F1nnCheung/Ternest.git
cd Ternest
npm ci
node node_modules/electron/install.js
npm start
```

若禁用了安装脚本，另运行 `node scripts/vendor.cjs` 生成本地终端资源。开发时可用 `npm start -- --data-dir=/absolute/path/to/test-profile` 隔离数据；Windows 使用对应的绝对路径。

## 检查与打包

```sh
npm run check
npm run check:release
npm test

npm run dist:mac -- --x64
npm run dist:mac -- --arm64
npm run dist:win -- --x64
npm run dist:linux
```

v1.0.4 开发版新增真实 OpenSSH 传输检查：在具备 `sshd` 和 `ssh-keygen` 的 macOS/Linux 上运行 `npm run test:sftp-openssh`；增加 `-- --large` 可验证实际超过 4 GiB 文件的上传、下载和 SHA-256，需预留至少 13 GiB 临时空间。测试使用本机回环地址、临时配置与密钥；不修改系统 SSH 配置，也不代替其他系统、实际休眠及网络切换验证。

建议在目标系统构建。桌面构建工作流支持手动运行或推送 `v*` 标签，产物保存为 Actions 附件，不自动发布 Release。安装包位于 `dist/`，名称自动包含版本、系统、架构及 Windows 包类型。

Linux 构建在 Linux x64 上重新编译 Electron 原生依赖，输出 AppImage 和 deb；独立的 `Build Linux release packages` 工作流支持从指定标签构建并核验原生终端。完整发布要求见 [发布流程](docs/releasing.md)。

桌面专项包括 `test:ui`、`test:vpn`、`test:sftp`、`test:forwarding`、`test:terminal-settings` 等，使用隔离数据，需要桌面会话及本机端口权限。更新文档截图运行 `npm run docs:screenshots`；从正式 SVG 重新生成平台图标运行 `npm run build:icons`。macOS 构建会校验深度严格签名；此检查不等于 Apple 公证。

当前尚未实现跳板机、SOCKS 动态转发、UDP 转发、Mosh、串口或团队权限。SFTP 尚不支持远程编辑和权限编辑。v1.0.4 开发版支持文件及文件夹上传/下载暂停与断点续传；同名项目可停止、跳过、替换或保留副本，同名文件夹还可合并（保留目标独有文件，覆盖同名普通文件）。替换文件夹会移除目标原有内容，符号链接不支持替换或合并。当前公开 v1.0.3 尚无续传及文件夹替换/合并。不递归跟随符号链接，传输不保留源权限和时间。

SFTP 两侧分别支持按名称、更新时间、文件类型和大小升降序排序，文件夹优先。底部平时显示项目数，存在筛选时显示可见数和目录总数；当前没有分页，一次最多加载 5000 项。

## 参与与许可

欢迎通过 [Issue](https://github.com/F1nnCheung/Ternest/issues) 和 PR 参与，开发约定见 [贡献指南](CONTRIBUTING.md)。漏洞报告请使用 [安全说明](SECURITY.md) 中的渠道。

项目代码及自制 Logo 采用 [MIT License](LICENSE)。功能图标使用 Lucide，第三方组件保留各自许可，见 [第三方声明](THIRD_PARTY_NOTICES.md) 和 [标识与素材来源](docs/assets.md)。
