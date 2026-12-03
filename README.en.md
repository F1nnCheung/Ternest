<p align="center"><img src="ui/assets/logo.svg" width="72" height="72" alt="Ternest logo"></p>

# Ternest

[简体中文](README.md) · **English**

Connect to your servers. Keep your connection data in your hands.

Ternest is a local-first SSH and SFTP desktop workspace for remote and local terminals, file transfers, TCP forwarding, and VPN profiles. Connection details stay in your encrypted vault. No Ternest account is required.

[Product website](https://f1nncheung.github.io/Ternest/) · [Releases and downloads](https://github.com/F1nnCheung/Ternest/releases) · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/F1nnCheung/Ternest/issues)

![Ternest host management in English](docs/images/hosts.en.png)

Screenshots come from the current application and use fictional `example.com` connection details. They contain no real hosts or credentials.

## Features

| Feature | Supported functionality |
| --- | --- |
| SSH and local terminals | Tabbed sessions; password, private key, and SSH Agent authentication; host fingerprint verification; local terminal font and interaction settings |
| Dual-pane SFTP | Local and remote browsing; search, hidden files, selection, drag and drop, recursive transfers, remote renaming and deletion |
| Directory tracking | Terminal and SFTP follow the working directory in the same SSH session; remote Bash, Zsh, and Fish support |
| TCP forwarding | Saved local and remote forwarding rules; listeners restricted to loopback addresses |
| Keys and snippets | Private key import, public fingerprints, associated hosts, and editable multiline commands with confirmation before insertion |
| VPN | Import or manually enter `.ovpn` TUN and WireGuard profiles; optional encrypted password storage; connect and disconnect |
| Local encryption and sync | Encrypted vaults and backups; configuration sync through a folder you manage |
| Appearance and locking | Chinese and English; light, dark, and system themes; manual, system-screen, and idle locking |

## Install and download

The current stable version is **1.0.0**, the first official Ternest release.

| System and processor | Package name |
| --- | --- |
| macOS Intel (x64) | [Ternest-1.0.0-macOS-x64.dmg](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.0/Ternest-1.0.0-macOS-x64.dmg) |
| macOS Apple Silicon (M series, arm64) | [Ternest-1.0.0-macOS-arm64.dmg](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.0/Ternest-1.0.0-macOS-arm64.dmg) |
| Windows x64 installer | [Ternest-1.0.0-Windows-x64-Setup.exe](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.0/Ternest-1.0.0-Windows-x64-Setup.exe) |
| Windows x64 portable | [Ternest-1.0.0-Windows-x64-Portable.exe](https://github.com/F1nnCheung/Ternest/releases/download/v1.0.0/Ternest-1.0.0-Windows-x64-Portable.exe) |

Download installers from the [latest official release](https://github.com/F1nnCheung/Ternest/releases/latest), or browse [past releases](https://github.com/F1nnCheung/Ternest/releases). Use the attached `SHA256SUMS.txt` to verify file integrity. Packages are not committed to the source repository. Linux packages are not currently provided.

On macOS, open the DMG and drag the app to Applications. Current builds use ad-hoc signing and have no Apple Developer ID signing or notarization, so macOS may report an unverified developer. Verify the source and checksum before allowing the app in System Settings → Privacy & Security. A damaged-app warning requires checking file integrity and is distinct from developer verification.

On Windows, use `Setup.exe` for the installation wizard or `Portable.exe` to run without installation. Current packages are unsigned. See the [verification record](docs/verification.md) for the limits of Apple Silicon and Windows hardware testing.

## Getting started

1. Create a master password with at least **6 characters**. It cannot be recovered; keep it safe.
2. Add a host with its address, port, username, and authentication method. You can leave the host password unsaved and enter it when connecting.
3. Verify the SHA-256 host fingerprint with the server administrator. A changed stored fingerprint blocks the connection.
4. Switch between terminal and SFTP in the same session. Directory changes wait for the shell prompt if the terminal is busy or has pending input.
5. For another device, export an encrypted backup, restore it using the same master password, then select the same sync folder.

The folder can be managed by Syncthing, cloud storage, or a network filesystem. Sync contains encrypted configuration, not SFTP file transfers. Deletions also sync, so keep independent backups. Two separately created vaults do not merge automatically.

The Settings menu jumps to appearance, encrypted folder sync, workspace locking, or local terminal settings. Sync intervals are 1, 5, 10, 15, 30, or 60 minutes. Idle locking supports 1–30 minutes or Never. Settings and instructions reflect the current macOS or Windows platform.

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

VPN passwords enter encrypted storage and sync only when Save password is selected. Unsaved passwords are cleared on locking or exit. WireGuard's “Tunnel enabled” state indicates local configuration, not a completed peer handshake. There is no kill switch. Scripts, plugins, and external credential files are not supported. Full end-to-end testing with real VPN servers, system authorization, routing, and DNS remains outstanding.

## Data and security

- Vaults use **AES-256-GCM**, with keys derived from the master password using scrypt. The project has not received an independent security audit.
- Locking hides the workspace, clears the vault decryption key, and prevents new input and file operations. Existing sessions, forwarding, VPN tunnels, and transfers already in progress keep running. Locking does not disconnect them.
- Encrypted backups and sync files use the `.ternest` extension. Export a backup before upgrading and update all syncing devices together.
- Data defaults to a `Ternest` folder in the system application data directory. Use `--data-dir` with an absolute path for another location.
- Local operations run with the current user's permissions. Encryption cannot protect a compromised operating system or an unlocked process. There is currently no interface for changing the master password, revoking devices, or remote wiping.

See [security](SECURITY.md), [data and privacy](PRIVACY.md), and the [verification record](docs/verification.md).

## Run from source

Use Node.js 24 LTS, npm, and a Windows or macOS desktop session.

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
```

Building on the target operating system is recommended. The desktop build workflow runs manually or on `v*` tags, producing Actions artifacts without publishing a Release. Packages go to `dist/`; names include the version, system, architecture, and Windows package type automatically.

Desktop checks include `test:ui`, `test:vpn`, `test:sftp`, `test:forwarding`, and `test:terminal-settings`. They use isolated data and require a desktop session and local port access. Run `npm run docs:screenshots` to refresh documentation screenshots and `npm run build:icons` to regenerate platform icons from the official SVG. macOS builds verify deep strict code signatures; this does not constitute Apple notarization.

Jump hosts, SOCKS dynamic forwarding, UDP forwarding, Mosh, serial connections, and team permissions are not implemented. SFTP has no resume, remote editing, or permission editing. Name conflicts offer Stop, Skip, confirmed replacement of regular files, or Keep both; folders and symbolic links cannot be replaced directly. Recursive transfers do not follow symlinks or preserve source permissions and timestamps.

Both SFTP panes independently sort by name, modification time, type, or size in either direction, with folders first. The footer shows the item count normally, or visible and total counts when filtered. There is no pagination; up to 5,000 entries load at once.

## Product website and deployment

Website sources live in `website/`. Run `npm run build:site` to generate static output in `artifacts/site/`.

`.github/workflows/site.yml` builds and deploys the website to GitHub Pages automatically when relevant files are pushed to **main**, with a manual trigger also available. Initially, select **GitHub Actions** under repository **Settings → Pages → Source**. The default URL is <https://f1nncheung.github.io/Ternest/>; Actions reports the actual deployment status.

The home page links to the latest version. Downloads use real Release assets and include version history, with an explicit unpublished state when no public Release exists. Deploying the website does not upload local packages. See [website preview and deployment](docs/website.md).

## Contributing and license

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for development guidelines and [SECURITY.md](SECURITY.md) for vulnerability reporting.

Project code and the custom logo use the [MIT License](LICENSE). Functional icons use Lucide. Third-party components retain their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [asset sources](docs/assets.md).
