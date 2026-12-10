#!/usr/bin/env bash
set -euo pipefail

# Safe local deployment script for /opt/dori.
# Never modifies host systemd user service `doriface-host.service` or `/opt/beszel/*`.

REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
DEPLOY_ROOT="${DORI_DEPLOY_ROOT:-/opt/dori}"
ORIGIN="${SELFHOST_ORIGIN:-https://dori.ninehills.tech}"
SIGNING_KEY="${DORI_SIGNING_KEY:-${DEPLOY_ROOT}/keys/release-signing.key}"
BUNDLE_DIR="${DORI_BUNDLE_DIR:-${REPO_ROOT}/dist/release-bundle}"
TARGETS="${DORI_HOST_TARGETS:-linux-x64}"

export PATH="${HOME}/.bun/bin:${PATH}"

if ! command -v bun >/dev/null 2>&1; then
  echo "error: bun not found in PATH" >&2
  exit 1
fi
if ! command -v docker >/dev/null 2>&1; then
  echo "error: docker not found in PATH" >&2
  exit 1
fi

echo "[1/4] Building release bundle into ${BUNDLE_DIR}..."
bun "${REPO_ROOT}/apps/selfhost/scripts/build-release.ts" \
  --out "${BUNDLE_DIR}" \
  --origin "${ORIGIN}" \
  --signing-key "${SIGNING_KEY}" \
  --targets "${TARGETS}"

echo "[2/4] Syncing static assets and releases into ${DEPLOY_ROOT}..."
mkdir -p "${DEPLOY_ROOT}/data" "${DEPLOY_ROOT}/releases" "${DEPLOY_ROOT}/www"

# Atomic-ish swap for www and releases while keeping /opt/dori/data and /opt/dori/keys intact.
rm -rf "${DEPLOY_ROOT}/www.next" "${DEPLOY_ROOT}/releases.next"
cp -a "${BUNDLE_DIR}/www" "${DEPLOY_ROOT}/www.next"
cp -a "${BUNDLE_DIR}/releases" "${DEPLOY_ROOT}/releases.next"
rm -rf "${DEPLOY_ROOT}/www.prev" "${DEPLOY_ROOT}/releases.prev"
[ -d "${DEPLOY_ROOT}/www" ] && mv "${DEPLOY_ROOT}/www" "${DEPLOY_ROOT}/www.prev"
[ -d "${DEPLOY_ROOT}/releases" ] && mv "${DEPLOY_ROOT}/releases" "${DEPLOY_ROOT}/releases.prev"
mv "${DEPLOY_ROOT}/www.next" "${DEPLOY_ROOT}/www"
mv "${DEPLOY_ROOT}/releases.next" "${DEPLOY_ROOT}/releases"
rm -rf "${DEPLOY_ROOT}/www.prev" "${DEPLOY_ROOT}/releases.prev"

echo "[3/4] Building and starting dori-selfhost container on 127.0.0.1:8092..."
docker build \
  -f "${REPO_ROOT}/apps/selfhost/deploy/Dockerfile" \
  -t dori-selfhost:latest \
  "${REPO_ROOT}"

cp "${REPO_ROOT}/apps/selfhost/deploy/docker-compose.yml" "${DEPLOY_ROOT}/docker-compose.yml"
sed -i 's|context: ../../..|context: '"${REPO_ROOT}"'|' "${DEPLOY_ROOT}/docker-compose.yml"
docker compose -f "${DEPLOY_ROOT}/docker-compose.yml" up -d --no-build

echo "[4/4] Verifying local health endpoint on http://127.0.0.1:8092/healthz..."
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:8092/healthz" >/dev/null 2>&1; then
    echo "dori-selfhost is healthy on 127.0.0.1:8092"
    curl -fsS "http://127.0.0.1:8092/healthz"
    echo
    exit 0
  fi
  sleep 1
done

echo "error: dori-selfhost did not become healthy within 30s" >&2
docker logs --tail 50 dori-selfhost >&2 || true
exit 1
