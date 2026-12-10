<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/brand/doriterm-mark-dark.svg" />
    <img src="apps/web/brand/doriterm-mark-light.svg" alt="Doriterm" width="128" height="128" />
  </picture>
</p>

<h1 align="center">Doriterm Self-Hosted</h1>

<p align="center">
  单域名全托管自部署开源 Relay、Web 终端、签名分发与遥测服务<br />
  Single-origin self-hosted open-source Relay, Web App, signed release distribution, and telemetry
</p>

<p align="center">
  <a href="#中文文档"><strong>中文文档</strong></a> ·
  <a href="#english-documentation"><strong>English</strong></a> ·
  <a href="https://dori.ninehills.tech">Web App</a> ·
  <a href="https://dori.ninehills.tech/get">Downloads (/get)</a> ·
  <a href="LICENSE">AGPL-3.0</a>
</p>

---

## 中文文档

### 简介

本仓库提供 **Doriterm 单域名全托管自部署方案**（以 `https://dori.ninehills.tech` 为例）。所有服务运行在同一域名下，不依赖任何官方托管基础设施，零官方域名外泄：

- **开源端到端加密 Relay**：在同一域名下提供 WebSocket 密文转发，中继节点无法解密终端内容。
- **Web App / PWA**：浏览器或手机主屏幕直接访问 `https://dori.ninehills.tech` 即可连接并管理全部主机终端。
- **一键安装与签名包分发**：统一提供 `install.sh`、`/get` 下载页、`/dl/*` 稳定下载链接、宿主机更新清单与 `herdr-core` (`hc`) 镜像，所有二进制均通过自有 Ed25519 公钥验签。
- **自建遥测服务**：可选遥测与诊断数据仅上报到自有域名，默认关闭，支持随时查询、开关或一键清除。

### 快速使用

#### 1. 在目标主机一键安装

支持 Linux 与 macOS（x64 / arm64）：

```sh
curl -fsSL https://dori.ninehills.tech | sh
```

安装脚本会自动完成以下操作：

1. 下载并校验 `doriface-host` 的 `SHA256SUMS.txt` 及 Ed25519 签名。
2. 如本机尚未安装 `hc`（`herdr-core`），自动从同一自建源安装验签后的版本。
3. 注册用户级后台服务（Linux 使用 `systemd --user`，macOS 使用 LaunchAgent）并打印首次配对二维码、链接与 8 位配对码。

> 默认安装**不会**向本地编码 Agent 目录写入任何 skill。如需同时安装精简的 `doriterm` Agent Skill，请显式传入 `--install-skills`：
>
> ```sh
> curl -fsSL https://dori.ninehills.tech | sh -s -- --install-skills
> ```
>
> 常用选项：`--no-service`（仅安装二进制）、`--no-pair`（跳过配对输出）、`--no-auto-update`（关闭自动更新）、`--uninstall`（卸载服务与二进制，保留密钥和已配对设备）。

#### 2. 浏览器配对与使用

1. 打开 Web 端：[https://dori.ninehills.tech](https://dori.ninehills.tech)（也可在手机或桌面浏览器中安装为 PWA）。
2. 扫描宿主机终端输出的二维码，或直接打开配对链接 / 输入 8 位配对码。
3. 核对双方指纹一致后确认信任，即可在浏览器中操作该主机终端。
4. 后续如需配对新设备，在目标主机执行 `doriface-host pair`。

#### 3. 全平台下载（`/get`）

访问 [https://dori.ninehills.tech/get](https://dori.ninehills.tech/get) 获取当前版本的全平台下载页，或直接使用稳定直链：

| 平台                          | 下载链接                                                                                                                                                                                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS（Apple Silicon）        | [dmg](https://dori.ninehills.tech/dl/mac-arm64.dmg)、[zip](https://dori.ninehills.tech/dl/mac-arm64.zip)                                                                                                                                                       |
| macOS（Intel）                | [dmg](https://dori.ninehills.tech/dl/mac-x64.dmg)、[zip](https://dori.ninehills.tech/dl/mac-x64.zip)                                                                                                                                                           |
| Windows（x64）                | [x64 安装包](https://dori.ninehills.tech/dl/win-x64.exe)                                                                                                                                                                                                       |
| Windows（ARM64）              | [arm64 安装包](https://dori.ninehills.tech/dl/win-arm64.exe)                                                                                                                                                                                                   |
| Linux（x64 / arm64）          | [x64 AppImage](https://dori.ninehills.tech/dl/linux-x64.AppImage)、[arm64 AppImage](https://dori.ninehills.tech/dl/linux-arm64.AppImage)、[x64 deb](https://dori.ninehills.tech/dl/linux-x64.deb)、[arm64 deb](https://dori.ninehills.tech/dl/linux-arm64.deb) |
| Web 客户端静态包 / 校验和文件 | [web.zip](https://dori.ninehills.tech/dl/web.zip)、[SHA256SUMS.txt](https://dori.ninehills.tech/dl/SHA256SUMS.txt)                                                                                                                                             |

#### 4. 多机 Mesh 与遥测管理

通过自有 Relay 将多台机器组成加密 Mesh（无需开放公网端口或配置 SSH）：

```sh
# 在已有成员机生成一次性邀请链接
doriface-host mesh pair

# 在新机器加入 Mesh（或安装时通过 DORIFACE_JOIN='<link>' 环境变量直接加入）
doriface-host mesh join '<link or code>'

# 查看成员状态 / 吊销成员
doriface-host mesh status
doriface-host mesh revoke <member>
```

遥测管理（默认关闭，仅指向自建域名）：

```sh
doriface-host telemetry status     # 查看遥测开关与上报域名
doriface-host telemetry enable     # 启用遥测
doriface-host telemetry disable    # 关闭遥测
doriface-host telemetry forget     # 删除服务端记录并重置本地标识
```

#### 5. Remote MCP（远程集群控制）

1. **服务端启用**：`apps/selfhost/deploy/docker-compose.yml` 默认通过 `SELFHOST_MCP_ENABLED=1` 开启 Remote MCP 网关（如需关闭可设为 `SELFHOST_MCP_ENABLED=0`）。入口地址为 `https://dori.ninehills.tech/mcp`，授权后默认即可访问整个 Mesh 集群中的所有在线主机，无需逐台运行 `doriface-host mcp on`。
2. **接入远程 Agent（全自动 OAuth，无需手动填写 Client ID / Secret）**：
   - **ChatGPT**：在 **Settings → Apps & Connectors** 开启 **Developer Mode**，添加自定义 MCP 服务器 `https://dori.ninehills.tech/mcp`，认证方式选择 **OAuth** 后点击连接。
   - **Claude.ai / Claude Code**：在 **Connectors** 添加 `https://dori.ninehills.tech/mcp`，或在终端执行 `claude mcp add --transport http dori https://dori.ninehills.tech/mcp` 后完成登录。
   - **Cursor / Antigravity**：在 MCP 配置文件填入 `https://dori.ninehills.tech/mcp`（Cursor 使用 `url`，Antigravity 使用 `serverUrl`），点击登录授权即可。
3. **授权审批与吊销**：
   - **已配对浏览器**：跳转授权页后直接点击 **Approve** 即可完成授权。
   - **未配对浏览器（日常只用 Desktop）**：在桌面端点击 **Connect a device → Phone or browser**（或在主机运行 `doriface-host mesh pair`）复制邀请链接粘贴到授权页，核对页面与桌面端弹窗显示的 6 位确认码一致后，在桌面端点击 **Approve** 即可自动完成回调。
   - **权限边界与吊销**：授权后具备全集群终端、命令与文件操作权限，不包含设备或 Mesh 管理权限；随时可在 **Settings → Machines / Devices**（带 `MCP` 标识的设备行）点击 **Revoke**，或在主机执行 `doriface-host mesh revoke <name>` 一键吊销。

### 自部署指南

#### 1. 环境要求

- Linux 服务器，已安装 **Docker** 与 **Docker Compose**
- 构建机安装 **Bun >= 1.4.5**（用于构建前端、编译 `doriface-host` 与签发发布包）
- 可选：构建机安装 `herdr-core` (`hc`)（或准备好各平台 `hc` 归档目录），用于同步签发自托管 `hc` 镜像
- 一个已解析到服务器的自有域名，以及支持 HTTPS 与 WebSocket 的反向代理（如 Caddy、Cloudflare Proxy）

#### 2. 首次生成 Ed25519 签名密钥并配置公钥/域名

生成独立的 32 字节 Ed25519 发布私钥（务必妥善保管，**切勿提交到 Git**），并导出对应的 Base64 公钥：

```sh
sudo mkdir -p /opt/dori/keys /opt/dori/data /opt/dori/releases /opt/dori/www
openssl rand -base64 32 | sudo tee /opt/dori/keys/release-signing.key >/dev/null
sudo chmod 600 /opt/dori/keys/release-signing.key

# 导出 Base64 公钥
bun -e '
import { readFileSync } from "node:fs";
import { parseReleaseSecret, releasePublicKey } from "./packages/crypto/src/release.ts";
console.log(releasePublicKey(parseReleaseSecret(readFileSync("/opt/dori/keys/release-signing.key", "utf8"))));
'
```

随后按你的自有部署信息完成两处替换：

1. **替换发布公钥**：将上一步输出的 Base64 公钥写入 [`packages/crypto/src/release-keys.ts`](packages/crypto/src/release-keys.ts) 的 `RELEASE_PUBLIC_KEYS`。
2. **替换为自有域名**：将仓库默认域名 `dori.ninehills.tech` 替换为你的域名（例如 `dori.example.com`），或在构建与启动时通过 `SELFHOST_ORIGIN`、`--origin` 等参数指定。

#### 3. 一键构建并签发发布包

安装依赖并运行 [`apps/selfhost/scripts/build-release.ts`](apps/selfhost/scripts/build-release.ts)，它会构建 Web App、落地页、编译目标平台的 `doriface-host`、生成带版本与域名标记的 `install.sh`、写入 `SHA256SUMS.txt` 与 Ed25519 签名并打包 `herdr-core` 镜像：

```sh
bun install
bun apps/selfhost/scripts/build-release.ts \
  --out dist/release-bundle \
  --origin https://dori.example.com \
  --signing-key /opt/dori/keys/release-signing.key \
  --targets linux-x64,linux-arm64,mac-arm64,mac-x64
```

将产物同步至运行目录（`/opt/dori/www` 与 `/opt/dori/releases`）：

```sh
cp -a dist/release-bundle/www/. /opt/dori/www/
cp -a dist/release-bundle/releases/. /opt/dori/releases/
```

> 若构建机即部署机，也可直接运行 [`apps/selfhost/deploy/deploy-local.sh`](apps/selfhost/deploy/deploy-local.sh) 完成构建、原子替换与容器启动（支持通过 `SELFHOST_ORIGIN`、`DORI_HOST_TARGETS`、`DORI_SIGNING_KEY` 覆盖默认值）。

#### 4. 启动 Docker Compose 与反代配置（Caddy / Cloudflare Proxy）

构建镜像并启动服务（默认监听宿主机 `127.0.0.1:8092`，数据持久化在 `/opt/dori/data`）：

```sh
SELFHOST_ORIGIN=https://dori.example.com \
  docker compose -f apps/selfhost/deploy/docker-compose.yml up -d --build
```

在宿主机 Caddy 配置反代（完整示例见 [`apps/selfhost/deploy/gateway-snippets/Caddyfile.snippet`](apps/selfhost/deploy/gateway-snippets/Caddyfile.snippet)）：

```caddyfile
https://dori.example.com {
	reverse_proxy 127.0.0.1:8092 {
		header_up X-Forwarded-Proto https
		header_up CF-Connecting-IP {http.request.header.CF-Connecting-IP}
		transport http {
			read_timeout 0
		}
	}
}
```

如果前置 **Cloudflare Proxy（小黄云）**：

- SSL/TLS 模式设为 **Full (strict)**，并在 Network 设置中保持 **WebSockets 开启**。
- 反代务必关闭读超时（如 Caddy 的 `read_timeout 0`），避免长连接 Relay WebSocket 被提前断开。
- 透传 `CF-Connecting-IP` 与 `X-Forwarded-Proto`，便于限流和正确识别源站协议；若不使用 Cloudflare，可在容器环境变量中设置 `SELFHOST_TRUST_CF_IP=0`。

#### 5. 上线验收

服务启动并配置好反代后，依次验证健康检查、下载页、安装脚本与端到端配对：

```sh
# 1. 健康检查
curl -fsS https://dori.example.com/healthz

# 2. 检查安装脚本与签名文件可访问
curl -fsSI https://dori.example.com/install.sh
curl -fsSI https://dori.example.com/dl/SHA256SUMS.txt
curl -fsSI https://dori.example.com/get

# 3. 隔离环境全流程安装、Relay 配对、终端读写与遥测验证
# 参考 docs/e2e-selfhost.md 执行完整端到端验收
```

完整的自动化隔离验收步骤见 [`docs/e2e-selfhost.md`](docs/e2e-selfhost.md)。

#### 6. 版本升级流程

1. 在部署仓库拉取最新代码并同步依赖：

   ```sh
   git pull --ff-only
   bun install
   ```

2. 使用同一把发布私钥重新构建并签发新版本（或直接执行 `apps/selfhost/deploy/deploy-local.sh`）：

   ```sh
   bun apps/selfhost/scripts/build-release.ts \
     --out dist/release-bundle \
     --origin https://dori.example.com \
     --signing-key /opt/dori/keys/release-signing.key \
     --targets linux-x64,linux-arm64,mac-arm64,mac-x64
   ```

3. 原子替换 `/opt/dori/www` 与 `/opt/dori/releases`（保留 `/opt/dori/data` 与 `/opt/dori/keys`），并重建启动容器：

   ```sh
   SELFHOST_ORIGIN=https://dori.example.com \
     docker compose -f apps/selfhost/deploy/docker-compose.yml up -d --build
   ```

4. 已安装宿主机默认会通过已签名清单自动更新；如需立即手动升级，重新执行一键安装命令即可（密钥与已配对设备不会丢失）。

---

## English Documentation

### Overview

This repository provides a **single-origin self-hosted Doriterm deployment** (illustrated with `https://dori.ninehills.tech`). Every component runs under your own domain with zero calls to upstream hosted endpoints:

- **Open-Source E2EE Relay**: WebSocket ciphertext relay on the same origin; the server never holds session keys or sees terminal contents.
- **Web App / PWA**: Open `https://dori.ninehills.tech` in any modern browser (or install it as a PWA) to access terminals across all paired machines.
- **One-Line Installer & Signed Distribution**: Serves `install.sh`, the `/get` downloads page, stable `/dl/*` links, signed host update manifests, and a signed `herdr-core` (`hc`) mirror verified by your own Ed25519 release key.
- **Self-Hosted Telemetry**: Optional diagnostics go solely to your own domain, stay disabled until explicitly enabled, and can be erased on demand.

### Quick Start

#### 1. Install on a Target Host

Linux and macOS (x64 / arm64):

```sh
curl -fsSL https://dori.ninehills.tech | sh
```

The installer verifies `SHA256SUMS.txt` and its Ed25519 signature, installs `doriface-host` (and `hc` if missing), registers a user service (`systemd --user` on Linux, LaunchAgent on macOS), and prints a pairing QR code, link, and 8-character code.

> By default, the installer does **not** inject any agent skills. Pass `--install-skills` explicitly to install the minimal `doriterm` agent skill:
>
> ```sh
> curl -fsSL https://dori.ninehills.tech | sh -s -- --install-skills
> ```
>
> Common flags: `--no-service`, `--no-pair`, `--no-auto-update`, `--uninstall` (removes the service and binary while preserving keys and paired devices).

#### 2. Pair in Your Browser

1. Open [https://dori.ninehills.tech](https://dori.ninehills.tech) (or install it as a PWA).
2. Scan the QR code printed on the host, open the pairing link, or type the 8-character code.
3. Verify the matching fingerprint to trust the host and start using its terminals.
4. Run `doriface-host pair` on the host whenever you want to pair another device.

#### 3. Downloads (`/get`)

Visit [https://dori.ninehills.tech/get](https://dori.ninehills.tech/get) for the platform download page, or use the direct `/dl/*` links listed in the table above (all verified against [`SHA256SUMS.txt`](https://dori.ninehills.tech/dl/SHA256SUMS.txt)).

#### 4. Multi-Machine Mesh & Telemetry

Link multiple machines over your self-hosted relay without SSH or open inbound ports:

```sh
doriface-host mesh pair                # generate a one-time invite on an existing member
doriface-host mesh join '<link>'       # join from a new machine (or install with DORIFACE_JOIN='<link>')
doriface-host mesh status              # list mesh members and relay state
doriface-host mesh revoke <member>     # revoke a member across the mesh
```

Manage telemetry on any host:

```sh
doriface-host telemetry status         # inspect status and target endpoint
doriface-host telemetry enable         # opt in
doriface-host telemetry disable        # opt out
doriface-host telemetry forget         # delete server records and reset local id
```

#### 5. Remote MCP (Remote Cluster Control)

1. **Server setup**: `apps/selfhost/deploy/docker-compose.yml` enables the Remote MCP gateway by default with `SELFHOST_MCP_ENABLED=1` (set `SELFHOST_MCP_ENABLED=0` to disable it). The MCP endpoint is `https://dori.ninehills.tech/mcp` and accesses all online hosts across your mesh by default without running `doriface-host mcp on` on each machine.
2. **Connect a remote agent (automatic OAuth, no manual Client ID / Secret)**:
   - **ChatGPT**: Enable **Developer Mode** under **Settings → Apps & Connectors**, add a custom MCP server pointing to `https://dori.ninehills.tech/mcp`, choose **OAuth** authentication, and connect.
   - **Claude.ai / Claude Code**: Add `https://dori.ninehills.tech/mcp` under **Connectors**, or run `claude mcp add --transport http dori https://dori.ninehills.tech/mcp` and authenticate.
   - **Cursor / Antigravity**: Add `https://dori.ninehills.tech/mcp` to your MCP config (`url` for Cursor, `serverUrl` for Antigravity) and click Connect / Authenticate.
3. **Approval and revocation**:
   - **Paired browser**: Click **Approve** directly on the authorization page.
   - **Unpaired browser (Desktop-only workflow)**: In Doriterm Desktop, open **Connect a device → Phone or browser** (or run `doriface-host mesh pair`), paste the invite link into the authorization page, verify the 6-digit confirmation code matches the Desktop popup, and click **Approve** in Desktop.
   - **Permissions and revocation**: Grants full cluster terminal, command, and file access with no device or mesh administration. Revoke anytime from **Settings → Machines / Devices** (labeled with an `MCP` badge) or by running `doriface-host mesh revoke <name>`.

### Self-Hosting Guide

#### 1. Prerequisites

- A Linux server with **Docker** and **Docker Compose**
- **Bun >= 1.4.5** on the build host (to build the web app, compile `doriface-host`, and sign releases)
- Optional: `herdr-core` (`hc`) binary (or prebuilt archives directory) on the build host to populate the signed `/core` mirror
- Your own domain behind an HTTPS reverse proxy with WebSocket support (e.g., Caddy and/or Cloudflare Proxy)

#### 2. Generate an Ed25519 Signing Key & Set Your Domain

Create a 32-byte Ed25519 release signing key (keep it private; **never commit it to Git**) and derive its Base64 public key:

```sh
sudo mkdir -p /opt/dori/keys /opt/dori/data /opt/dori/releases /opt/dori/www
openssl rand -base64 32 | sudo tee /opt/dori/keys/release-signing.key >/dev/null
sudo chmod 600 /opt/dori/keys/release-signing.key

bun -e '
import { readFileSync } from "node:fs";
import { parseReleaseSecret, releasePublicKey } from "./packages/crypto/src/release.ts";
console.log(releasePublicKey(parseReleaseSecret(readFileSync("/opt/dori/keys/release-signing.key", "utf8"))));
'
```

Then configure your instance:

1. **Set your release public key**: update `RELEASE_PUBLIC_KEYS` in [`packages/crypto/src/release-keys.ts`](packages/crypto/src/release-keys.ts) with the Base64 public key printed above.
2. **Set your domain**: replace the default `dori.ninehills.tech` domain with your own (e.g. `dori.example.com`), or pass `--origin` / `SELFHOST_ORIGIN` when building and starting services.

#### 3. Build & Sign the Release Bundle

Run [`apps/selfhost/scripts/build-release.ts`](apps/selfhost/scripts/build-release.ts) to build the web client, landing site, `doriface-host` binaries, stamped `install.sh`, signed `SHA256SUMS.txt` / host manifests, and the `herdr-core` mirror:

```sh
bun install
bun apps/selfhost/scripts/build-release.ts \
  --out dist/release-bundle \
  --origin https://dori.example.com \
  --signing-key /opt/dori/keys/release-signing.key \
  --targets linux-x64,linux-arm64,mac-arm64,mac-x64
```

Copy the bundle into the runtime directories (`/opt/dori/www` and `/opt/dori/releases`):

```sh
cp -a dist/release-bundle/www/. /opt/dori/www/
cp -a dist/release-bundle/releases/. /opt/dori/releases/
```

> On a single host, you can run [`apps/selfhost/deploy/deploy-local.sh`](apps/selfhost/deploy/deploy-local.sh) to build, atomically swap static/release assets, and restart the container in one step.

#### 4. Start Docker Compose & Configure Reverse Proxy (Caddy / Cloudflare Proxy)

Start the container (binds `127.0.0.1:8092` and persists SQLite state in `/opt/dori/data`):

```sh
SELFHOST_ORIGIN=https://dori.example.com \
  docker compose -f apps/selfhost/deploy/docker-compose.yml up -d --build
```

Configure Caddy in front of `127.0.0.1:8092` (full snippet in [`apps/selfhost/deploy/gateway-snippets/Caddyfile.snippet`](apps/selfhost/deploy/gateway-snippets/Caddyfile.snippet)):

```caddyfile
https://dori.example.com {
	reverse_proxy 127.0.0.1:8092 {
		header_up X-Forwarded-Proto https
		header_up CF-Connecting-IP {http.request.header.CF-Connecting-IP}
		transport http {
			read_timeout 0
		}
	}
}
```

When using **Cloudflare Proxy**:

- Set SSL/TLS encryption mode to **Full (strict)** and ensure **WebSockets** are enabled.
- Disable upstream read timeouts on your reverse proxy (`read_timeout 0` in Caddy) so long-lived Relay WebSocket connections stay open.
- Forward `CF-Connecting-IP` and `X-Forwarded-Proto`; if you are not behind Cloudflare, set `SELFHOST_TRUST_CF_IP=0` in the container environment.

#### 5. Verify the Deployment

```sh
curl -fsS https://dori.example.com/healthz
curl -fsSI https://dori.example.com/install.sh
curl -fsSI https://dori.example.com/dl/SHA256SUMS.txt
curl -fsSI https://dori.example.com/get
```

For full isolated end-to-end verification (installer signature check, Relay pairing, terminal I/O, and telemetry register/upload/forget), follow [`docs/e2e-selfhost.md`](docs/e2e-selfhost.md).

#### 6. Upgrading

1. Pull the latest changes and install dependencies (`git pull --ff-only && bun install`).
2. Re-run `apps/selfhost/scripts/build-release.ts` with the same signing key (or run `apps/selfhost/deploy/deploy-local.sh`).
3. Atomically replace `/opt/dori/www` and `/opt/dori/releases` while preserving `/opt/dori/data` and `/opt/dori/keys`, then run `docker compose -f apps/selfhost/deploy/docker-compose.yml up -d --build`.
4. Connected hosts automatically pick up new signed releases on their update channel, or you can re-run the one-line installer to upgrade immediately without losing keys or paired devices.

---

## License

[AGPL-3.0](LICENSE)
