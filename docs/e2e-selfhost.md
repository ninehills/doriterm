# Self-hosted E2E Verification (`dori.ninehills.tech`)

Document-driven end-to-end verification against the live single-origin deployment at `https://dori.ninehills.tech`.
Every fenced block tagged `sh from-zero-live` is executed sequentially in an isolated temporary `$HOME` so it never
touches an existing host service (`doriface-host.service`) or user state directory.

## 1. Install and verify release signature

Download and run the installer from `https://dori.ninehills.tech/install.sh` with `--no-service --no-pair`. The
installer verifies `SHA256SUMS.txt` and its Ed25519 signature (`SHA256SUMS.txt.sig`) against the embedded release
public key and installs `doriface-host` and `hc` into `$HOME/.local/bin`:

```sh from-zero-live
export DORIFACE_ORIGIN="${DORIFACE_ORIGIN:-https://dori.ninehills.tech}"
export DORIFACE_RELAY_URL="${DORIFACE_RELAY_URL:-wss://dori.ninehills.tech}"
export DORITERM_TELEMETRY_ENDPOINT="${DORITERM_TELEMETRY_ENDPOINT:-https://dori.ninehills.tech}"
export PATH="$HOME/.local/bin:$PATH"
curl -fsSL "${DORIFACE_ORIGIN}/install.sh" | sh -s -- --no-service --no-pair
doriface-host --version
hc --version
```

## 2. Start isolated host on `wss://dori.ninehills.tech` and create a pairing link

Start `doriface-host` with a dedicated state directory and isolated `hc` runtime directory, wait until `host.sock` is
ready and the relay uplink logs `relay: connected`, then generate a single-use pairing link targeting
`https://dori.ninehills.tech`:

```sh from-zero-live
export DORIFACE_HOST_STATE_DIR="$HOME/host-state"
export DORIFACE_CLIENT_STATE_DIR="$HOME/client-state"
export XDG_RUNTIME_DIR="$HOME/runtime"
export XDG_STATE_HOME="$HOME/state"
export XDG_CONFIG_HOME="$HOME/config"
mkdir -p "$DORIFACE_HOST_STATE_DIR" "$DORIFACE_CLIENT_STATE_DIR" "$XDG_RUNTIME_DIR" "$XDG_STATE_HOME" "$XDG_CONFIG_HOME"
chmod 700 "$XDG_RUNTIME_DIR"

doriface-host --state-dir "$DORIFACE_HOST_STATE_DIR" --relay "$DORIFACE_RELAY_URL" --listen 127.0.0.1:0 >"$HOME/host.log" 2>&1 &
echo $! >"$HOME/host.pid"

for _ in $(seq 1 80); do
  if [ -S "$DORIFACE_HOST_STATE_DIR/host.sock" ] && grep -q "relay: connected" "$HOME/host.log" 2>/dev/null; then
    break
  fi
  sleep 0.25
done
test -S "$DORIFACE_HOST_STATE_DIR/host.sock"
grep -q "relay: connected" "$HOME/host.log"

doriface-host pair --no-qr --wait-host 15 --state-dir "$DORIFACE_HOST_STATE_DIR" --relay "$DORIFACE_RELAY_URL" --web-origin "$DORIFACE_ORIGIN" >"$HOME/pair.txt"
grep -q "dori.ninehills.tech" "$HOME/pair.txt"
```

## 3. Pair through the relay and verify terminal interaction

Connect a second isolated client over `wss://dori.ninehills.tech` using the pairing link, open a terminal via `hc`,
execute a shell expression, and verify the PTY output round-trips end-to-end (when opening the link in a browser, visit
the `https://dori.ninehills.tech/pair#...` URL from `$HOME/pair.txt`, confirm the fingerprint with **They match**, and
run commands in the web terminal):

```sh from-zero-live
PAIR_LINK="$(grep -m1 '^https://' "$HOME/pair.txt")"
HOST_ID="$(awk '$1 == "host" { print $2; exit }' "$HOME/pair.txt")"
test -n "$PAIR_LINK"
test -n "$HOST_ID"
doriface-host connect --state-dir "$DORIFACE_CLIENT_STATE_DIR" "$PAIR_LINK" </dev/null

TERM_ID="$(hc --json run --bg -- sh -c 'printf "dori-e2e-%s\n" "$((6 * 7))" && sleep 2' | jq -r '.address')"
test -n "$TERM_ID"
for _ in $(seq 1 40); do
  if hc read "$TERM_ID" 2>/dev/null | grep -q "dori-e2e-42"; then
    break
  fi
  sleep 0.25
done
hc read "$TERM_ID" | grep -q "dori-e2e-42"
hc kill "$TERM_ID" 2>/dev/null || true
```

## 4. Verify telemetry register, OTLP `/v1/logs` upload, and `/v1/forget`

Verify that telemetry registers an ingest key, accepts schema-valid OTLP `/v1/logs` records, and deletes the install
record on `/v1/forget` directly against `https://dori.ninehills.tech`:

```sh from-zero-live
doriface-host telemetry enable --state-dir "$DORIFACE_HOST_STATE_DIR"
doriface-host telemetry status --state-dir "$DORIFACE_HOST_STATE_DIR" | grep -q "dori.ninehills.tech"

INSTALL_ID="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
INSTALL_HASH="$(printf '%s' "$INSTALL_ID" | sha256sum | awk '{print $1}')"
INSTANCE_ID="$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')"
RECORD_UID="$(cat /proc/sys/kernel/random/uuid)"
NOW_NANO="$(date +%s)000000000"

INGEST_KEY="$(curl -fsSL -X POST "${DORITERM_TELEMETRY_ENDPOINT}/v1/register" \
  -H 'content-type: application/json' \
  -d "{\"product\":\"doriterm\",\"install_hash\":\"${INSTALL_HASH}\"}" | jq -r '.key')"
test -n "$INGEST_KEY"

OTLP_PAYLOAD="$(jq -nc \
  --arg hash "$INSTALL_HASH" \
  --arg instance "$INSTANCE_ID" \
  --arg uid "$RECORD_UID" \
  --arg nano "$NOW_NANO" \
  '{
    resourceLogs: [{
      resource: {
        attributes: [
          { key: "service.name", value: { stringValue: "doriterm" } },
          { key: "service.version", value: { stringValue: "0.1.47" } },
          { key: "service.instance.id", value: { stringValue: $instance } },
          { key: "omo.install.hash", value: { stringValue: $hash } },
          { key: "omo.schema.version", value: { intValue: "1" } },
          { key: "omo.surface", value: { stringValue: "host" } },
          { key: "omo.ci", value: { boolValue: true } },
          { key: "os.type", value: { stringValue: "linux" } },
          { key: "host.arch", value: { stringValue: "amd64" } },
          { key: "telemetry.sdk.name", value: { stringValue: "opentelemetry" } },
          { key: "telemetry.sdk.language", value: { stringValue: "nodejs" } },
          { key: "telemetry.sdk.version", value: { stringValue: "0.1.0" } }
        ]
      },
      scopeLogs: [{
        scope: { name: "doriterm", version: "0.1.47" },
        logRecords: [{
          timeUnixNano: $nano,
          observedTimeUnixNano: $nano,
          eventName: "omo.doriterm_app_started",
          attributes: [
            { key: "log.record.uid", value: { stringValue: $uid } },
            { key: "omo.traffic", value: { stringValue: "test" } },
            { key: "omo.channel", value: { stringValue: "stable" } },
            { key: "omo.launch_kind", value: { stringValue: "cold" } }
          ]
        }]
      }]
    }]
  }')"

LOGS_RESP="$(curl -fsSL -X POST "${DORITERM_TELEMETRY_ENDPOINT}/v1/logs" \
  -H 'content-type: application/json' \
  -H "x-omo-ingest-key: ${INGEST_KEY}" \
  -d "$OTLP_PAYLOAD")"
printf '%s\n' "$LOGS_RESP" | jq -e '(.partialSuccess.rejectedLogRecords // 0) == 0' >/dev/null

curl -fsSL -X POST "${DORITERM_TELEMETRY_ENDPOINT}/v1/forget" \
  -H 'content-type: application/json' \
  -d "{\"install_id\":\"${INSTALL_ID}\"}" | grep -q "deadline_days"

doriface-host telemetry forget --state-dir "$DORIFACE_HOST_STATE_DIR"
```

## 5. Clean up isolated processes

Stop the temporary `doriface-host` and `hc` server processes started by this run:

```sh from-zero-live
if [ -f "$HOME/host.pid" ]; then
  kill "$(cat "$HOME/host.pid")" 2>/dev/null || true
fi
hc server stop 2>/dev/null || true
```
