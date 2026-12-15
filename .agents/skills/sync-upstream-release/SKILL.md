---
name: sync-upstream-release
description: >-
  同步上游 sisyphuslabs/doriterm 提交到本自托管仓库，执行强制外联/安全/签名/协议/多路径/hc 变化审计与全仓门禁，并按 v1.0.48+（1.0.x）版本号与 Tag 规则执行桌面端构建与自托管发版上线。当用户要求同步上游、合并 upstream/dev、审计上游更新或发布新版本时使用。
---

# 上游同步、变化审计与自托管发版（`v1.0.48+`）

本 Skill 用于将上游 `sisyphuslabs/doriterm` 更新安全合入本自托管仓库（`ninehills/doriterm` / `https://dori.ninehills.tech`），严格拦截外联泄漏与自托管回归，并按 `v1.0.48+` 规范发版上线。

> 所有 `bun` 命令请确保 `PATH="$HOME/.bun/bin:$PATH"`。

---

## 分支与版本红线

1. **分支隔离**：
   - `dev` **仅做** `upstream/dev`（`https://github.com/sisyphuslabs/doriterm.git`）的 `--ff-only` 镜像，禁止直接在 `dev` 提交任何自托管修改。
   - 所有自托管修改、上游合并、审计修复与发版操作均在 **`main`** 分支执行。
2. **版本号与 Git Tag 规则（`v1.0.48+`）**：
   - 后续版本号与 Tag 统一使用 **`1.0.x` / `v1.0.x`** 序列，从 **`v1.0.48+`** 起步（例如 `1.0.48`、`1.0.49`、`1.0.50`…），与上游 `0.1.x` 彻底隔离。
   - 每次正式发版必须在 `apps/desktop/package.json` 严格递增 SemVer（如 `1.0.49`）并执行 `bun install --lockfile-only`，同步推送 `main` 与对应 `v1.0.x` Tag，确保桌面端与 Host 自更新稳定触发。
   - 仅同步代码、配置或文档且用户明确要求**不发版**时，禁止修改 `apps/desktop/package.json` 版本号或打新 Tag。

---

## 第 1 步：同步上游并预览差异

在工作区干净的前提下，先镜像 `dev`，预览差异后再合入 `main`：

```bash
# 1. 拉取上游与远端最新提交
git fetch upstream
git fetch origin

# 2. dev 分支仅做 upstream/dev 的 --ff-only 镜像并同步到 origin/dev
git checkout dev
git merge --ff-only upstream/dev
git push origin dev

# 3. 合并前先预览上游提交与变更范围
git log --oneline main..dev
git diff --stat main...dev

# 4. 切回 main 执行 merge（保留完整合并历史，禁止 rebase 改写 main）
git checkout main
git merge dev
```

记录合并前基线提交（`MERGE_BASE=$(git rev-parse HEAD~1)`），供第 2 步审计扫描增量变更使用。如有合并冲突，解决冲突时必须以本仓库自托管配置与安全保护为准。

---

## 第 2 步：强制 6 项变化审计清单

每次合并上游后，**必须逐项完成以下 6 项审计**，任何一项不通过均不得推送或发版。

### 1. 外联、遥测与日志零泄漏

检查上游变更是否重新带入上游域名或第三方遥测/报错上报端点：

```bash
# 扫描本次合并相对 main 原 HEAD 的新增行中是否出现上游/第三方域名
git diff HEAD~1..HEAD -- ':!CHANGELOG.md' ':!changes/*' ':!bun.lock' \
  | grep -E '^\+[^+]' \
  | grep -Ein 'doriterm\.com|omo\.dev|dori\.bot|sisyphuslabs|herdr\.dev|sentry\.io|posthog' || true

# 核查 GitHub Workflows 中 Sentry DSN 必须全为空字符串 ""
grep -rn 'SENTRY_DSN' .github/workflows/

# 核查默认遥测上报端点仅指向 https://dori.ninehills.tech
grep -rn 'DEFAULT_OTLP_ENDPOINT\|VITE_DORITERM_TELEMETRY_ENDPOINT' \
  packages/telemetry/src/env.ts apps/selfhost/scripts/build-release.ts
```

**核查要点**：

- 运行期代码与构建配置中严禁出现 `doriterm.com`、`omo.dev`、`dori.bot`、`sisyphuslabs`、`herdr.dev`、`sentry.io`、`posthog` 外联请求（注释/历史链接/Service Label `dev.omo.doriface-host` 除外，须逐条确认非网络外联）。
- `.github/workflows/build-desktop.yml`、`release.yml`、`deploy-web.yml` 中 `VITE_SENTRY_DSN`、`SENTRY_DSN_APP`、`SENTRY_DSN_HOST` 均保持 `""`。
- `packages/telemetry/src/env.ts` 的 `DEFAULT_OTLP_ENDPOINT` 与 `apps/selfhost/scripts/build-release.ts` 仅指向 `https://dori.ninehills.tech`。

### 2. 签名公钥与自更新保护

```bash
# 核查签名公钥未被上游覆盖
cat packages/crypto/src/release-keys.ts

# 核查桌面端更新源、macOS ad-hoc 降级与 ready 错误处理
grep -n 'UPDATE_ORIGIN\|isAdHocMacApp\|manualMacDownloadUrl\|state === "ready"' \
  apps/desktop/src/main/updater.ts
```

**核查要点**：

- `packages/crypto/src/release-keys.ts` 中 `RELEASE_PUBLIC_KEYS` 必须且仅包含自托管公钥 `t2MjvlLDogEj3TeBb6eIPih3372sxqZ3k+aIq50McT8=`。
- `apps/desktop/src/main/updater.ts`：
  - `UPDATE_ORIGIN` 为 `"https://dori.ninehills.tech"`。
  - macOS ad-hoc 签名打包（`isAdHocMacApp`）检测到更新时自动进入 `manual` 状态并引导下载 DMG（`manualMacDownloadUrl`）。
  - `updater.on("error", ...)` 在 `downloading` 与 `ready` 状态下均触发 `#fail("download", error.message)`，防止安装阶段吞错。
- 运行单测确认未回归：`PATH="$HOME/.bun/bin:$PATH" bun test apps/desktop/test/updater.test.ts`。

### 3. 一键安装与 Skills 保护

```bash
# 核查 install.sh 默认源、压缩传输、SHA-256 去重与 opt-in skills
grep -n 'GET_ORIGIN\|REPO_RELEASES\|--compressed\|local_sha\|install_skills\|--install-skills' \
  apps/host/install/install.sh

# 核查打包的 Agent Skill 仅包含单一精简 skills/doriterm
cat apps/host/src/skill/bundled.ts
ls -la skills/
grep -rn 'doriterm-ultimate\|omo\.dev' apps/host/src/skill/ skills/ || true
```

**核查要点**：

- `apps/host/install/install.sh`：
  - `GET_ORIGIN` 默认 `https://dori.ninehills.tech`，`REPO_RELEASES` 默认 `https://github.com/ninehills/doriterm/releases`。
  - 保留已安装二进制 SHA-256 哈希去重逻辑（本地校验和命中时跳过重复下载）。
  - 下载 `curl` 请求携带 `--compressed`。
  - 默认 `install_skills=0`，不自动向本地 Agent 目录注入 Skills，仅显式传 `--install-skills` 时安装。
- `apps/host/src/skill/bundled.ts` 仅打包单一精简 `skills/doriterm`（严禁上游合并重新带回 `doriterm-ultimate` 或 `omo.dev` 引导链接）。
- 运行安装与 Skill 单测：`PATH="$HOME/.bun/bin:$PATH" bun test apps/host/install/install.test.ts apps/host/install/install-skill.test.ts apps/host/install/install-get.test.ts`。

### 4. Relay 协议、多路径热切换与自托管网关

检查上游是否改动了传输协议、加密、Relay 客户端、SW 或自托管分发链路：

```bash
git diff --stat HEAD~1..HEAD -- \
  docs/transport.md packages/crypto packages/protocol packages/relay-client \
  apps/relay apps/selfhost apps/web/src/sw.ts apps/web/src/connection
```

**核查要点**：

- 若 `docs/transport.md` 或 `packages/{crypto,protocol,relay-client}` 有变更，必须同步审计 `apps/relay` 协议兼容性。
- 核查 `apps/web/src/sw.ts` 的 `SINGLE_DOMAIN_DENYLIST` 保留全部单域名后端路由（`v1|dl|v|desktop|host|core|stats|privacy|telemetry|docs|get|healthz|storage-mark|install.sh|beta`），避免 Service Worker 将下载/API 拦截回 SPA `index.html`。
- 核查 `apps/selfhost/src/distribution.ts` 与 `apps/selfhost/src/static.ts`：单域名路由、多段 `206 multipart/byteranges`（桌面端 `.blockmap` 差分更新必需）以及预压缩静态 `.gz` sidecar 均保持正常。
- 执行无 Mock 集成与热切测试：

```bash
PATH="$HOME/.bun/bin:$PATH" bun test ./tests/relay
PATH="$HOME/.bun/bin:$PATH" bun test \
  packages/crypto/src/switch-link.test.ts \
  apps/host/src/multipath.hc.test.ts \
  apps/desktop/test/direct-forward-multipath.test.ts \
  apps/web/src/connection/multipath-ui.test.tsx \
  packages/relay-client/src/multipath/multipath-controller.test.ts
PATH="$HOME/.bun/bin:$PATH" bun run --cwd apps/selfhost test
```

### 5. `herdr-core (hc)` 推荐版本核查

```bash
# 核查 HC_VERSION_RECOMMENDED / HC_VERSION_FLOOR 及默认镜像源
grep -n 'HC_VERSION_' packages/protocol/src/hc-version.ts
grep -n 'DEFAULT_RELEASES_URL\|verifyRelease' apps/host/src/hc-release.ts
ls -la /opt/dori/hc-* 2>/dev/null || true
```

**核查要点**：

- 确认 `apps/host/src/hc-release.ts` 中 `DEFAULT_RELEASES_URL` 仍为 `"https://dori.ninehills.tech"`，且签名校验流程完整。
- 核对 `packages/protocol/src/hc-version.ts` 中的 `HC_VERSION_RECOMMENDED`（当前基线为 `0.1.22`）与 `HC_VERSION_FLOOR` 是否升级。
- **若 `HC_VERSION_RECOMMENDED` 升级**：发版前必须拉齐 5 个平台压缩包至 `/opt/dori/hc-<ver>/`：
  - `herdr-core-linux-x86_64.tar.gz`
  - `herdr-core-linux-aarch64.tar.gz`
  - `herdr-core-macos-x86_64.tar.gz`
  - `herdr-core-macos-aarch64.tar.gz`
  - `herdr-core-windows-x86_64.zip`

### 6. 全仓门禁与 Web Bundle 预算

```bash
# 1. 全仓快速门禁（必须 0 warnings / 0 errors）
PATH="$HOME/.bun/bin:$PATH" bun run check:fast

# 2. 受影响模块无 Mock 集成测试（结合第 2/3/4 项按需补跑）
PATH="$HOME/.bun/bin:$PATH" bun test ./tests/relay
PATH="$HOME/.bun/bin:$PATH" bun run --cwd apps/selfhost test

# 3. Web 构建与初始 Bundle 预算校验
PATH="$HOME/.bun/bin:$PATH" bun run --cwd apps/web build
PATH="$HOME/.bun/bin:$PATH" bun apps/web/perf/bundle-budget.ts
```

审计与门禁全部通过后，推送同步提交到 `origin/main`（`git push origin main`），并复核远端 GitHub Actions workflow 状态（避免上游新增的定时/部署 workflow 自动激活报错）：

```bash
# 仅保留自托管 Build Desktop 为 active，其余上游新增的 workflow 一律禁用（不删 YAML 以避免后续合并冲突）
gh workflow list --all -R ninehills/doriterm
# 若发现新增的上游 active workflow：gh workflow disable <ID> -R ninehills/doriterm
```

---

## 第 3 步：后续按 `v1.0.48+` 规则发版上线流程

仅当准备发布新版本时执行本节（版本号从 `v1.0.48+` 递增，例如下一个版本 `1.0.49`）：

### 3.1 递增版本并触发 Desktop 多平台构建

```bash
# 1. 修改 apps/desktop/package.json 中的 "version" 为下一个 1.0.x（例如 "1.0.49"）
# 2. 更新 lockfile 校验
PATH="$HOME/.bun/bin:$PATH" bun install --lockfile-only
PATH="$HOME/.bun/bin:$PATH" bun run check:fast

# 3. 提交并推送 main 与 v1.0.x Tag（push tag 自动触发 build-desktop.yml）
VERSION="1.0.49"
git add apps/desktop/package.json bun.lock
git commit -m "release: v${VERSION}"
git tag "v${VERSION}"
git push origin main "v${VERSION}"
```

如需手动触发或重跑 Desktop 构建，可执行：

```bash
gh workflow run build-desktop.yml --ref main -f version="${VERSION}"
```

### 3.2 下载桌面更新清单并生成自托管签名发布包

等待 `Build Desktop` 的 `assemble` 任务将安装包和更新清单发布到 GitHub Releases。仅下载 `latest*.yml`（共约 2 KB），省去约 1.3 GB 的桌面产物同步，缩短发版时间并减少服务器带宽占用。

自托管网关仅保留桌面更新清单、`doriface-host`、`hc` 归档、`install.sh` 及相关清单、校验和与签名文件。通过 `/dl/*`、`/v/*`、`/desktop/*` 请求未镜像的桌面安装包（`.dmg`、`.zip`、`.AppImage`、`.deb`、`.exe`）和差分更新文件（`.blockmap`）时，网关返回 HTTP 302，跳转到对应版本的 GitHub Releases 文件。已镜像的历史文件仍由网关直接提供。

```bash
VERSION="1.0.49"
HC_VER="0.1.22" # 与 packages/protocol/src/hc-version.ts 中 HC_VERSION_RECOMMENDED 保持一致

rm -rf "/tmp/dori-desktop-v${VERSION}"
gh release download "v${VERSION}" -R ninehills/doriterm -p "latest*.yml" -D "/tmp/dori-desktop-v${VERSION}"

PATH="$HOME/.bun/bin:$PATH" bun apps/selfhost/scripts/build-release.ts \
  --version "${VERSION}" \
  --origin https://dori.ninehills.tech \
  --signing-key /opt/dori/keys/release-signing.key \
  --targets linux-x64,linux-arm64,mac-x64,mac-arm64 \
  --desktop-dir "/tmp/dori-desktop-v${VERSION}" \
  --hc-version "${HC_VER}" \
  --hc-dir "/opt/dori/hc-${HC_VER}" \
  --out /opt/dori/bundle
```

### 3.3 同步产物上线（保留旧版本支持差分更新）

```bash
# Web / Landing 静态产物完整镜像同步
rsync -a --delete /opt/dori/bundle/www/ /opt/dori/www/

# Releases 目录严禁 --delete！必须保留历史 releases/v* 以保证桌面端 .blockmap 差分更新
rsync -a /opt/dori/bundle/releases/ /opt/dori/releases/

# 重建并平滑启动自托管网关容器
docker compose -f apps/selfhost/deploy/docker-compose.yml up -d --build
```

### 3.4 线上验收（Web 探针与安装去重验证）

```bash
# 1. Web / SW / CSP / /healthz / /build.json 线上探针校验
EXPECTED_SHA="$(git rev-parse HEAD)" \
  PATH="$HOME/.bun/bin:$PATH" bun .github/scripts/probe-web.ts https://dori.ninehills.tech

# 2. 验证下载页与压缩传输、SHA-256 哈希去重安装（在隔离临时目录执行两次，第二次应命中哈希跳过下载）
TEST_HOME="$(mktemp -d)"
curl -fsSL https://dori.ninehills.tech/install.sh \
  | HOME="${TEST_HOME}" sh -s -- --no-service --no-pair --bin-dir "${TEST_HOME}/bin"
curl -fsSL https://dori.ninehills.tech/install.sh \
  | HOME="${TEST_HOME}" sh -s -- --no-service --no-pair --bin-dir "${TEST_HOME}/bin"
rm -rf "${TEST_HOME}"
```

确认 `/healthz`、`/get`、`/desktop/stable/latest*.yml`、`/host/stable.json` 与二次安装哈希去重输出均正常后，本次发版闭环完成。
