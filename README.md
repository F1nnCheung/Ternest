# Ternest

本地优先的 SSH 与 SFTP 桌面客户端。管理服务器连接、使用终端和传输文件，将连接资料保存在自己的加密保险库中。

[English introduction](#english) · [贡献指南](CONTRIBUTING.md) · [安全报告](SECURITY.md)

![Ternest 主机管理界面，使用虚构示例资料](docs/images/hosts.png)

## 功能

- **SSH 与本机终端**：多会话页签，支持密码、私钥和 SSH Agent 认证；首次连接核对指纹，已保存指纹变化时阻止连接。
- **双栏 SFTP**：左侧本机、右侧服务器，支持目录浏览、搜索、隐藏项、多选、拖拽、递归上传下载，以及远程重命名和删除文件/空目录。
- **目录联动**：同一 SSH 会话内，终端和 SFTP 切换时跟随当前目录，支持远程 Bash、Zsh、Fish。终端忙碌或有未提交输入时，等待返回命令提示符后同步。
- **加密资料与备份**：主机、保存的凭据、命令片段、服务器指纹和转发规则保存在本机保险库，可导出加密备份。
- **自主管理同步**：选择由 Syncthing、网盘或网络文件系统管理的文件夹，在设备间合并加密配置，无需项目提供的账号或同步服务器。
- **TCP 端口转发**：本地/远程转发，监听限制在回环地址；规则保存后手动启动。
- **外观与锁定**：中英文、浅色/深色/跟随系统，手动、系统锁屏和可配置的空闲锁定。

## 平台与项目状态

项目仍在开发中。桌面运行和打包目标为 Windows x64、macOS Intel 和 Apple Silicon；本轮本地测试平台为 macOS，其他平台结果以对应 GitHub Actions 和实际运行结果为准。Linux 可运行部分源码测试，暂未提供 Linux 安装包或完整桌面支持承诺。

当前版本为 0.11.0。本仓库不附带预构建安装包；请从源码运行，或在本机/构建工作流中生成安装包。未配置开发者签名与 macOS 公证，构建得到的程序可能显示未识别开发者提示。

## 从源码运行

建议 Node.js 24 LTS 和 npm，需要可用的桌面会话。

```sh
git clone https://github.com/F1nnCheung/Ternest.git
cd Ternest
npm ci
node node_modules/electron/install.js
npm start
```

如果禁用了全部安装脚本，运行 `node scripts/vendor.cjs` 生成本地资源后再启动。开发时可使用 `npm start -- --data-dir=/absolute/path/to/profile` 指定隔离配置目录；Windows 请传入对应的绝对路径。

## 开始使用

1. 首次打开设置至少 12 个字符的主口令。主口令无法找回，请妥善保管。
2. 新建主机，填写地址、端口、用户名和认证方式。密码可选择不保存，加密私钥的口令在连接时输入。
3. 连接前将 SHA-256 指纹与服务器管理员提供的信息核对；不要只因弹窗出现就直接信任。
4. 通过顶部“终端/SFTP”切换当前会话。SFTP 复用 SSH 连接，服务器需启用 SFTP 子系统。
5. 需要配置同步时，在设置中选择外部工具管理的同步目录。默认同步间隔 15 秒，可关闭。

添加另一台设备时，先从已有设备导出加密 `.harbor` 文件，在新设备首次启动页用相同主口令从备份恢复，然后选择同一同步目录。不要在新设备另建独立空保险库；不同保险库不会自动合并。

同步的是连接配置，SFTP 传输文件不进入配置保险库。并发编辑同一记录时按逻辑版本和设备标识选出最终记录，删除也会同步，因此应保留独立备份。

## 安全与数据

保险库使用 AES-256-GCM，主口令通过 scrypt（N=32768、r=8、p=1）派生密钥。格式、版本、保险库标识和加密参数可见，记录内容位于密文内。采用标准算法不等于已通过安全审计，项目尚未经过独立审计。

锁定遮盖界面、清除保险库解密密钥并禁止新输入和文件操作；已有 SSH、本机终端、转发和已开始的传输继续在后台运行，解锁后恢复。锁定不会结束远程程序；关闭会话或退出应用才会结束连接。JavaScript 运行时无法保证所有历史明文字符串被立即擦除。

本机终端和文件操作使用当前系统用户权限。远程操作会直接影响服务器上的文件和进程。持有保险库和主口令的人可以读取配置；项目尚无主口令变更、设备撤销、远程擦除或指纹重置界面。

详见 [安全说明](SECURITY.md) 与 [数据和隐私说明](PRIVACY.md)。

### 旧版本兼容

全新配置使用系统应用数据目录下的 `Ternest` 文件夹。若未找到新的保险库但检测到旧版本的 `Harbor SSH`、`harbor-ssh` 或 `Harbor` 配置目录，会继续使用旧目录中的保险库；不会自动复制或删除它们。`--data-dir` 始终优先。

为兼容既有备份和多设备同步，保险库继续使用 `.harbor` 扩展名和原格式标识，不因品牌更名改变加密格式。应用使用新的安装标识；升级前建议先导出加密备份。

## 已知限制

- 尚未实现跳板机、SOCKS 动态转发、UDP 转发、Mosh、串口及团队权限。
- SFTP 每个目录最多显示 5000 项，递归传输最多 100000 项、64 层；不支持断点续传、远程编辑或权限编辑。
- 同名目标不覆盖或合并，符号链接和特殊文件不参与递归传输；目标名称必须符合本机文件系统规则。
- 传输不保留源文件时间、权限和可执行位。意外断线后可能留下 `.harbor-upload-*.part` 临时内容，重连后可检查清理。
- 同步、备份及锁定不能防护已被控制的操作系统、解锁中的进程或恶意远程服务器。

## 测试

```sh
npm run check
npm run check:release
npm test
```

桌面测试使用临时本机 SSH 服务和隔离配置目录，不连接个人服务器；需要桌面会话及本机端口权限。

| 命令 | 验证范围 |
| --- | --- |
| `npm run test:e2e` | SSH、终端交互、加密备份与恢复 |
| `npm run test:ssh` | 私钥认证、指纹确认及指纹变化阻断 |
| `npm run test:sftp` | SFTP 浏览、目录操作和文件传输 |
| `npm run test:ui` | 主机页、搜索、键盘操作和窄窗口 |
| `npm run test:workspace` | 双栏拖拽、主题及语言 |
| `npm run test:workbench` | 文件搜索、多选及锁定恢复 |
| `npm run test:directories` | 真实远程 Shell 目录联动（macOS/Linux 测试主机） |
| `npm run test:local` | 本机 PTY、窗口尺寸及进程清理 |
| `npm run test:forwarding` | 本地/远程 TCP 转发 |
| `npm run test:settings` | 偏好、同步与自动锁定 |

测试截图写入被 Git 忽略的 `artifacts/`。详细运行记录见 [验证说明](docs/verification.md)。

## 打包

```sh
npm run dist:win -- --x64
npm run dist:mac -- --arm64
npm run dist:mac -- --x64
```

请在对应操作系统上构建。`.github/workflows/build.yml` 支持手动触发或推送版本标签，在各自平台测试和构建；结果存为工作流附件，不自动创建 Release。产物位于 `dist/`，该目录不提交到源码仓库。

## 贡献与许可

欢迎通过 [Issue](https://github.com/F1nnCheung/Ternest/issues) 和 PR 参与，开发约定见 [CONTRIBUTING.md](CONTRIBUTING.md)，版本变化见 [CHANGELOG.md](CHANGELOG.md)。

项目代码采用 [MIT License](LICENSE)。第三方组件保留各自许可，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。当前界面标识和功能图标来自 Lucide，保留其 ISC 与部分图标的 MIT 声明；它们不属于项目独占图形，详见 [素材来源](docs/assets.md)。

## English

Ternest is a local-first SSH and SFTP desktop client with tabbed remote and local terminals, a dual-pane file manager, encrypted connection storage, folder-based configuration sync, and TCP forwarding.

Windows and macOS are the desktop build targets. Use Node.js 24 LTS, run `npm ci`, `node node_modules/electron/install.js`, and `npm start`. The project is under development and has not received an independent security audit. Existing `.harbor` encrypted vaults remain compatible. See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for contribution, reporting, and license information.
