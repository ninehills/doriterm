FROM oven/bun:1.4.5 AS runtime

WORKDIR /app

COPY package.json bun.lock tsconfig.base.json ./
COPY patches ./patches
COPY packages ./packages
COPY packages/mcp-gateway/package.json ./packages/mcp-gateway/package.json
COPY apps/get ./apps/get
COPY apps/host/package.json ./apps/host/package.json
COPY apps/push-bridge ./apps/push-bridge
COPY apps/relay ./apps/relay
COPY apps/selfhost ./apps/selfhost

RUN bun install --frozen-lockfile --ignore-scripts --production

ENV NODE_ENV=production \
    SELFHOST_HOST=0.0.0.0 \
    SELFHOST_PORT=8092 \
    SELFHOST_ORIGIN=https://dori.ninehills.tech \
    SELFHOST_DATA_DIR=/opt/dori/data \
    SELFHOST_RELEASES_DIR=/opt/dori/releases \
    SELFHOST_WEB_DIR=/opt/dori/www/web \
    SELFHOST_LANDING_DIR=/opt/dori/www/landing

EXPOSE 8092

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:8092/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "apps/selfhost/src/main.ts"]
