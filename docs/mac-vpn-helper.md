# macOS VPN 系统组件

系统组件实现保留，但默认关闭。当前发布配置使用应用管理员密码框向本次 sudo 请求提交密码，不要求开发者签名、公证或注册组件；密码不保存，不提供 Touch ID。以下内容仅适用于以后显式启用的系统组件模式。

## 重新启用

完成下述签名、公证、引擎部署和实机验证后，将 `package.json` 的 `ternestFeatures.macVpnSystemHelper` 从 `false` 改为 `true`，重新构建。这个构建选项同时控制主进程连接路由、管理员密码 IPC、界面说明和组件操作入口；不能通过界面或环境变量临时切换。默认关闭时原生源码、构建脚本和测试仍保留，不会注册或调用特权组件。不要仅因为已有证书就启用，仍应完成实际系统授权及网络清理验证。

启用后，用户从 VPN 页面选择“启用 VPN 系统组件”，确认后进入系统设置的“登录项与扩展”批准。授权界面和管理员验证由 macOS 提供；系统可能要求密码，是否提供 Touch ID 取决于系统版本、硬件及授权策略。该模式不接收管理员密码，也不修改 PAM、sudoers 或系统认证策略。

批准后，组件由 launchd 管理，连接请求通过签名校验的 XPC 通道发送；该模式不使用应用密码框或 sudo，也不在失败后自动回退到密码方式。组件被系统禁用、签名变化或重新安装时，可能需要重新批准。当前机器没有 Developer ID 签名身份，尚未验证实际注册、系统授权或 Touch ID。

## 发布条件

- macOS 13 或更新版本，应用安装在 `/Applications/Ternest.app`。
- 主应用、原生桥接应用及特权辅助应用使用同一 Apple Developer Team 的 Developer ID Application 签名，并完成公证。辅助组件不使用 Apple 网络扩展，不申请 VPN Network Extension 权限。
- 正式签名构建关闭 Electron 的 RunAsNode、NODE_OPTIONS 和调试入口，开启 ASAR 完整性及仅加载 ASAR。正式权限清单只保留 JIT，保持系统库验证，原生模块需要同一 Team 签名。构建后校验会拒绝缺少这些限制的 Developer ID 签名包。
- 安装可信、适用于目标架构的独立连接引擎。系统组件不会下载引擎、执行任意命令或接受界面传入的可执行文件路径。

`npm run build:mac-vpn -- x64` 和 `npm run build:mac-vpn -- arm64` 生成各架构的原生组件；构建安装包时 `beforePack` 自动执行，无需手动拷贝。构建机需要 Xcode Command Line Tools。默认 `mac.identity` 仍为临时签名；正式构建需明确覆盖身份并配置公证凭据，例如：

```sh
npm run dist:mac -- --x64 --config.mac.identity="Developer ID Application: YOUR NAME (YOURTEAMID)" --config.mac.notarize=true
```

公证凭据通过构建环境或本机 Keychain 配置，不应写入仓库。发布前应验证嵌套组件签名、主应用公证票据、首次批准、拒绝和撤销后的行为，并在 Intel 与 Apple Silicon 实机验证。正式签名包会关闭调试入口，不能使用依赖主进程 Inspector 的 Playwright Electron 启动方式验证；界面自动化在隔离的源码或临时签名测试包执行，正式包另做实际安装验证。

## 引擎安装要求

特权组件固定检测 `/Library/Application Support/Ternest/Engines/bin`、`/Library/Application Support/Ternest/Engines/sbin` 及 `/opt/homebrew`、`/usr/local`、`/opt/local` 下的常见 `bin`、`sbin` 目录。引擎、真实路径上的所有父目录及非系统动态库必须属于 root，且不能允许 group、other 或扩展 ACL 写入。动态库支持系统库、绝对路径和 `@loader_path`；尚不解析 `@rpath` 或 `@executable_path`，存在这些依赖时会拒绝运行。

`.ovpn` 使用 `openvpn` 可执行文件。WireGuard 需要 `bash`、`wg-quick`、`wg` 和 `wireguard-go`，系统组件监督启动和断开流程。仅安装图形客户端不代表这些命令已就绪。

普通 Homebrew 安装通常允许当前用户改写引擎或其依赖，不能直接交给长期运行的 root 组件执行。应由管理员使用可信安装包，在专用 Engines 目录部署引擎及其受保护的依赖；所有架构及动态库路径应由该安装包保证。Ternest 目前不提供这样的引擎安装包或迁移工具。不要为了绕过检查而批量改变整个 Homebrew 目录的权限，也不要配置免密码 sudo。检测到命令存在只表示发现引擎，组件仍会在每次启动前验证权限与依赖。

## 数据与生命周期

配置由后端校验后经标准输入发送给桥接进程，再通过 XPC 交给组件；特权端再次校验允许的配置指令。证书和密钥写入 root 专用的随机 `/private/var/run/ternest-vpn.*` 目录，目录权限 700、文件权限 600。账号密码只经内存和受控终端传递，不写入命令行。系统组件不接收本机管理员密码。

断开会等待引擎和临时文件清理完成。WireGuard 清理失败保留活动状态与重试入口。应用或桥接进程退出会触发组件清理，桥接失联时应用保留未确认状态，可用新通道重试并确认；另一个系统用户不能接管现有会话。系统崩溃、强制终止组件或引擎故障仍可能留下网络设置和临时文件。

VPN 页面可在没有活动连接时“移除 VPN 系统组件”；特权端也会拒绝在隧道活动时移除，并阻止移除期间启动新连接。移除不删除加密保存的 VPN 配置。用户也可在系统设置中撤销组件批准；再次启用需要重新批准。更新组件后应先断开，移除旧注册，再运行新版本启用，避免系统继续引用旧的组件版本。

## 验证

`npm run test:mac-vpn` 编译原生组件并在普通用户权限下检查签名拒绝、原生配置校验和真实 PTY 的模拟启动、失败清理、重试与临时文件删除。该命令不会注册组件、请求管理员授权、调用 Touch ID 或更改网络。`npm test` 覆盖桥接状态、签名条件、受控消息、连接失联和恢复。通过这些测试不代表已完成特权注册、签名信任边界或真实隧道的独立安全审计。
