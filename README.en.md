<p align="center"><img src="ui/assets/logo.svg" width="72" height="72" alt="Ternest logo"></p>

# Ternest

[简体中文](README.md) · **English**

Connect to your servers. Keep your connection data in your hands.

Ternest is a local-first SSH and SFTP desktop workspace for remote and local terminals, file transfers, TCP forwarding, and VPN profiles. Connection details stay in your encrypted vault. No Ternest account is required.

[Product website](https://f1nncheung.github.io/Ternest/) · [Illustrated user guide (Chinese)](https://f1nncheung.github.io/Ternest/help/) · [Releases and downloads](https://github.com/F1nnCheung/Ternest/releases) · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/F1nnCheung/Ternest/issues)

![Ternest host management in English](docs/images/hosts.en.png)

Screenshots come from the current application and use fictional `example.com` connection details. They contain no real hosts or credentials.

## Features

| Feature | Supported functionality |
| --- | --- |
| SSH and local terminals | Tabbed sessions; password, private key, and SSH Agent authentication; host fingerprint verification; local terminal font and interaction settings |
| Dual-pane SFTP | Local and remote browsing; search, hidden files, selection, drag and drop, recursive transfers, remote renaming and recursive deletion; archives and operation history |
| Directory tracking | Terminal and SFTP follow the working directory in the same SSH session; remote Bash, Zsh, and Fish support |
| TCP forwarding | Saved local and remote forwarding rules; listeners restricted to loopback addresses |
| Keys and snippets | Private key import, public fingerprints, associated hosts, and editable multiline commands with confirmation before insertion |
| VPN | Import or manually enter `.ovpn` TUN and WireGuard profiles; optional encrypted password storage; connect and disconnect |
| Local encryption and resource backups | Encrypted vaults, scheduled backups and manual export; restore on another computer and choose whether to enable locking |
| Appearance and locking | Chinese and English; light, dark, and system themes; manual, system-screen, and idle locking |

## Install and download

Current release: **v1.0.3**, with macOS, Windows and Linux packages.

| System and processor | Package name |
| --- | --- |
| macOS Intel (x64) | [Ternest-1.0.3-macOS-x64.dmg](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.3/Ternest-1.0.3-macOS-x64.dmg) |
| macOS Apple Silicon (M series, arm64) | [Ternest-1.0.3-macOS-arm64.dmg](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.3/Ternest-1.0.3-macOS-arm64.dmg) |
| Windows x64 installer | [Ternest-1.0.3-Windows-x64-Setup.exe](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.3/Ternest-1.0.3-Windows-x64-Setup.exe) |
| Windows x64 portable | [Ternest-1.0.3-Windows-x64-Portable.exe](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.3/Ternest-1.0.3-Windows-x64-Portable.exe) |
| Linux x64 AppImage | [Ternest-1.0.3-Linux-x64.AppImage](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.3/Ternest-1.0.3-Linux-x64.AppImage) |
| Linux x64 Debian / Ubuntu | [Ternest-1.0.3-Linux-x64.deb](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.3/Ternest-1.0.3-Linux-x64.deb) |

Download installers from the [latest official release](https://github.com/F1nnCheung/Ternest/releases/latest), or browse [past releases](https://github.com/F1nnCheung/Ternest/releases). Use the attached `SHA256SUMS.txt` to verify file integrity. Packages are not committed to the source repository.

On macOS, open the DMG and drag the app to Applications. Current builds use ad-hoc signing and have no Apple Developer ID signing or notarization, so macOS may report an unverified developer. Verify the source and checksum before allowing the app in System Settings → Privacy & Security. A damaged-app warning requires checking file integrity and is distinct from developer verification.

On Windows, use `Setup.exe` for the installation wizard or `Portable.exe` to run without installation. Current packages are unsigned. See the [verification record](docs/verification.md) for the limits of Apple Silicon and Windows hardware testing.

Linux x64 packages include AppImage and deb. A graphical desktop and an available system keyring (GNOME Secret Service or KWallet) are required. Make the AppImage executable before running; FUSE 2 support is required. On Debian/Ubuntu use `sudo apt install ./Ternest-1.0.3-Linux-x64.deb`. The app refuses plaintext fallback when secure storage is unavailable. VPN connections are not supported on Linux.

## v1.0.4 candidate: connection recovery and file transfers (unreleased)

After a network failure, SSH tabs stay open for a fixed 60-second reconnection window. Unfinished SFTP files and folders resume automatically after validating unchanged sources, destinations and partial content. Expiry closes the tab and cancels unfinished work; later connectivity cannot revive it. Explicit exits and manual closes end immediately. Commands and other file operations are not replayed, and completed changes are not rolled back. Locking cancels recovery; remote partial files may need manual cleanup after an outage. This behavior is unreleased and is absent from earlier local packages. See [session recovery](docs/help/hosts.md).

SSH terminals support server-side lrzsz `rz` uploads and `sz` downloads. Drop files or folders into the terminal to upload via SFTP directly to the current terminal folder, with no directory confirmation. File and folder name conflicts still show the conflict dialog. All three show progress and retained results below the terminal and share activity records with SFTP. The panel fits the latest three records; scroll down for older records. The server must provide lrzsz. ZMODEM supports regular files smaller than 4 GiB, without protocol resume; use SFTP for folders and resumable transfers. This feature has not been released; public downloads remain at v1.0.3.

The candidate also improves folder uploads, recursive deletion and cancellation. Matching folders can be replaced or merged, with fresh approval when a destination changes. It fixes Enter submission in the macOS VPN administrator dialog and OpenVPN disconnects while waiting for credentials. See the [v1.0.4 candidate release notes](docs/releases/1.0.4.md) for changes, the six-package plan and validation limits.

The December 17 native candidates were built on their target systems. Six-package source, version, architecture, integrity and unified checksum checks passed, along with automated checks and packaged SFTP recovery on both macOS architectures, mounted Intel Vim layout checks, Windows native CI and Linux packaged native-shell checks. Earlier Windows installer/launcher, OpenVPN/DNS/uninstall/adapter and Linux container GUI/real GNOME keyring results retain their original candidate scope. Apple Silicon user hardware acceptance was waived. Normal Linux desktop sandbox/FUSE and Windows WireGuard real connections remain deferred. See the [candidate release notes](docs/releases/1.0.4.md) for exact scopes; automated checks do not imply complete hardware acceptance.

## Getting started

In the v1.0.4 development version, the interface follows the system language until you choose a language manually: Chinese locales use Chinese; all other locales default to English. Linux checks `LC_ALL`, `LC_MESSAGES`, then `LANG`. Choose Chinese or English in Settings → Appearance → Language; this device preference takes priority over the system language. The current public v1.0.3 release still requires switching to English manually.

1. Start directly in the host list. Workspace locking is off by default. Enable it in Settings to set a device password of at least **6 characters** and a security question.
2. Add a host with its address, port, username, and authentication method. You can leave the host password unsaved and enter it when connecting.
3. Verify the SHA-256 host fingerprint with the server administrator. A changed stored fingerprint blocks the connection.
4. Switch between terminal and SFTP in the same session. Directory changes wait for the shell prompt if the terminal is busy or has pending input.
5. Enable automatic backups and set an independent backup passphrase. Choose a `.ternest` file, then enter its passphrase to restore into an empty vault on another computer; device locking and recovery settings are not inherited.

Each backup is a separate encrypted configuration snapshot. SFTP transfers are excluded, earlier backups are retained, and files in the folder are never read or merged. Keep additional copies on another device.

Backups and workspace locking are both off by default. Backup passphrase, interval, folder, status and export appear only when backups are enabled. Enabling backups creates Ternest in the system Documents folder. Selecting a folder containing `.ternest` files prompts you to restore without importing automatically. Password, recovery and idle-lock controls, the lock button and system screen-lock behavior require workspace locking. Disabling locking keeps your password and security question for reuse when re-enabled. Windows uninstall removes configuration. On macOS use the in-app uninstall cleanup; dragging the app to Trash alone leaves configuration. Independent backups are kept.

## What changes in v1.0.3

- The VPN authorization terminal stays expanded while connecting or reconnecting. Success collapses it and keeps the status card visible.
- A failed connection retains the status card, expanded terminal and output after the process exits. A clean disconnect hides the card.
- SFTP compression and extraction support cancellation, with progress for publishing results and cleanup and improved concurrency.
- Host forms let you select an existing group or enter a new group.

See the [v1.0.3 release notes](docs/releases/1.0.3.md) and [VPN guide](https://f1nncheung.github.io/Ternest/help/vpn.html) for details.

## What changes in v1.0.2

- SFTP gains recursive folder deletion, bounded concurrent uploads and server-side archives using existing tools only. No components are installed on your server. Windows ZIP attributes are recognized; unsafe paths, links and overwrites are rejected.
- Upload, download, archive and delete results share the bottom activity panel. Running transfers stay visible when switching to the terminal.
- Workspace locking and resource backups are separate and optional. Security answers only need to be nonempty. Use Forgot password below the current-password field to reset using your security question; disabling and re-enabling locking retains your settings.
- Settings and its menu follow Appearance, Local terminal, Lock workspace, Resource backups and About Ternest.

![SFTP with uploads, extraction and deletion results in the bottom activity panel](docs/images/manual/sftp.en.png)

![Resource backup switch, independent passphrase, schedule and status](docs/images/manual/sync.en.png)

See the [file management guide](https://f1nncheung.github.io/Ternest/help/files.html) and [backup and locking guide](https://f1nncheung.github.io/Ternest/help/backup-sync.html) for detailed steps.

## VPN support

![Ternest VPN profile management in English](docs/images/vpn.en.png)

This screenshot shows profile management without starting a real VPN connection. Compatibility depends on protocols and configuration formats, not on a provider's brand.

| Protocol | Implemented support | Requirements and limits |
| --- | --- | --- |
| `.ovpn` TUN | Self-contained profiles with embedded certificates; UDP/TCP; account or client certificate authentication; connection fields and full configuration text | Separately installed compatible engine on macOS/Windows, plus a Windows driver; macOS does not configure DNS for this protocol automatically |
| WireGuard `.conf` | Standard Interface/Peer profiles, multiple peers, IPv4/IPv6, routes, IP-based DNS, preshared keys, and keepalive | macOS needs `wg-quick`, `wg`, `wireguard-go`, and a recent Bash; Windows needs the matching tunnel service executable and driver |
| IKEv2/IPsec, proprietary enterprise login, mesh-service account login | Not implemented | These services cannot be connected by entering their account credentials alone |

Your provider must allow exporting compatible profiles. Ternest supplies no VPN account, server, or bundled engine. One tunnel runs at a time. The VPN page explains support limits and checks each connection engine.

On macOS, an app dialog requests the local administrator password for the current authorization only. It is not saved, and this flow does not support Touch ID. Windows uses system UAC. The retained macOS system helper is disabled by default and requires signing, notarization, and hardware validation before explicit enablement; see the [helper documentation](docs/mac-vpn-helper.md).

VPN passwords enter encrypted storage and later resource backups only when Save password is selected. Unsaved passwords are cleared on locking or exit. WireGuard's “Tunnel enabled” state indicates local configuration, not a completed peer handshake. There is no kill switch. Scripts, plugins, and external credential files are not supported. The user confirmed successful macOS administrator authorization and VPN connection using Enter in the password dialog. Other protocols, platforms, and routing/DNS combinations have not received full end-to-end validation; see the [verification record](docs/verification.md).

## Data and security

- Vaults use **AES-256-GCM**. When locking is enabled, the unlock password derives a key through scrypt; when disabled, system secure storage protects the decryption credential. The backup passphrase derives an independent key. Passwords are not stored in plaintext. The project has not received an independent security audit.
- Locking hides the workspace, clears the vault decryption key, and prevents new input and file operations. Existing sessions, forwarding, VPN tunnels, and transfers already in progress keep running. Locking does not disconnect them.
- Encrypted backups use the `.ternest` extension. Export a backup before upgrading; older backups can still be restored.
- Data defaults to a `Ternest` folder in the system application data directory. Use `--data-dir` with an absolute path for another location.
- Local operations run with the current user's permissions. Encryption cannot protect a compromised operating system or unlocked process. Device password changes do not affect other devices or existing backups. Security questions are excluded from backups. Changing the data password affects new backups; older backups still need their original data password and are not revoked. Remote wiping is unavailable.

See [security](SECURITY.md), [data and privacy](PRIVACY.md), and the [verification record](docs/verification.md).

## Run from source

Use Node.js 24 LTS, npm, and a Windows, macOS or Linux desktop session. Linux requires an available system keyring.

```sh
git clone https://github.com/F1nnCheung/Ternest.git
cd Ternest
npm ci
node node_modules/electron/install.js
npm start
```

If install scripts are disabled, also run `node scripts/vendor.cjs` to generate local terminal resources. Use `npm start -- --data-dir=/absolute/path/to/test-profile` for isolated development data, with the appropriate absolute path on Windows.

## Checks and packaging

```sh
npm run check
npm run check:release
npm test

npm run dist:mac -- --x64
npm run dist:mac -- --arm64
npm run dist:win -- --x64
npm run dist:linux
```

The v1.0.4 development version adds a native OpenSSH transfer check: run `npm run test:sftp-openssh` on macOS/Linux with `sshd` and `ssh-keygen` available. Add `-- --large` to verify uploads, downloads and SHA-256 for a file larger than 4 GiB; reserve at least 13 GiB of temporary space. Tests use loopback networking and temporary configurations and keys without changing system SSH settings. They do not replace validation on other systems, actual sleep/wake or network changes.

Building on the target operating system is recommended. The desktop build workflow runs manually or on `v*` tags, producing Actions artifacts without publishing a Release. Packages go to `dist/`; names include the version, system, architecture, and Windows package type automatically.

Linux builds run on Linux x64, rebuild native modules for Electron and produce AppImage and deb packages. The separate `Build Linux release packages` workflow accepts a source tag and verifies the native terminal. See the [release procedure](docs/releasing.md) for the complete platform and documentation requirements.

Desktop checks include `test:ui`, `test:vpn`, `test:sftp`, `test:forwarding`, and `test:terminal-settings`. They use isolated data and require a desktop session and local port access. Run `npm run docs:screenshots` to refresh documentation screenshots and `npm run build:icons` to regenerate platform icons from the official SVG. macOS builds verify deep strict code signatures; this does not constitute Apple notarization.

Jump hosts, SOCKS dynamic forwarding, UDP forwarding, Mosh, serial connections, and team permissions are not implemented. SFTP has no remote editing or permission editing. The v1.0.4 development version adds pause/resume for file and folder uploads/downloads. Name conflicts offer Stop, Skip, Replace or Keep both; matching folders also offer Merge, which keeps destination-only files and overwrites matching regular files. Replacing a folder removes its old contents. Symbolic links cannot be replaced or merged. The current public v1.0.3 release does not include resume or folder replacement/merging. Recursive transfers do not follow symlinks or preserve source permissions and timestamps.

Both SFTP panes independently sort by name, modification time, type, or size in either direction, with folders first. The footer shows the item count normally, or visible and total counts when filtered. There is no pagination; up to 5,000 entries load at once.

## Contributing and license

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for development guidelines and [SECURITY.md](SECURITY.md) for vulnerability reporting.

Project code and the custom logo use the [MIT License](LICENSE). Functional icons use Lucide. Third-party components retain their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [asset sources](docs/assets.md).
