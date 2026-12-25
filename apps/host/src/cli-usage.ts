import { DEFAULT_RELAY_URL } from "@doriface/crypto";

/** `doriface-host --help`: the serve options and every subcommand's one-line form. */
export const USAGE = `usage: doriface-host [options]
       doriface-host pair [options]
       doriface-host devices list|revoke <id>
       doriface-host mcp on|off|status [--state-dir <dir>]
       doriface-host mcp join <paired-hostId> [--state-dir <dir>]
       doriface-host fingerprint
       doriface-host connect <hostId | pairing link | code>
       doriface-host mesh pair | mesh join <mesh link | code> | mesh join --from-file <file>
       doriface-host mesh status [--json] | mesh revoke [--compromised] <member> | mesh rename <member> <name> | mesh leave
       doriface-host relay usage [--json]   (what this computer passed through the relay, counted here only)
       doriface-host audit status [--json]  (where the log of remote calls on this machine is, and its write counts)
       doriface-host update [--channel stable|beta] | verify-release <SHA256SUMS.txt> <SHA256SUMS.txt.sig>
       doriface-host skill install [--dir <dir>]... | skill status [--json] | skill uninstall
       doriface-host telemetry status|enable|disable|forget [--json] [--state-dir <dir>]
       doriface-host resume-exec <launch file>   (typed into a terminal by the host to resume a program)

  --listen <host:port>  where to listen (default 127.0.0.1:7766, or any free port for a profile; loopback only)
  --hc <path>           the herdr-core binary (default hc)
  --install-hc          install (or update) herdr-core into ~/.local/bin from a release Doriterm signed (signature-verified), then exit
  --session <name>      the hc session to reach (hc connect --session; a profile's default is doriterm-<profile>)
  --token <token>       the client token; visible to other local users in the process list, so prefer $DORIFACE_HOST_TOKEN (default: that, else 32 random bytes)
  --print-token         print the token on stdout once listening
  --exit-with-stdin     stop once standard input ends: the desktop app holds it, so the host it starts never outlives it
  --unsafe-listen       allow a non-loopback --listen (plaintext: anyone who can reach it gets a shell)
  --direct-listen <h:p> where to serve the encrypted-only /v1/e2ee direct listener (default $DORIFACE_DIRECT_LISTEN, else 0.0.0.0:0)
  --lan-listen <h:p>    alias for --direct-listen
  --no-direct           disable the encrypted /v1/e2ee direct listener (relay and loopback only)
  --advertise-url <u>   explicit direct /v1/e2ee URL(s) to advertise (comma-separated or repeatable; default $DORIFACE_ADVERTISE_URL)
  --state-dir <dir>     host keys and paired devices (default $DORIFACE_HOST_STATE_DIR, else $XDG_STATE_HOME/doriface-host,
                        or $XDG_STATE_HOME/doriface-host-profiles/<profile>)
  --relay <url>         the relay this host keeps an encrypted-only uplink to (default $DORIFACE_RELAY_URL, else ${DEFAULT_RELAY_URL})
  --relay-traffic <c>   optional traffic bucket for tests or opt-in internal hosts: test or internal (default $DORIFACE_RELAY_TRAFFIC)
  --local-only          run with no relay at all: only this computer reaches the host (the desktop app and terminals
                        here); pairing a device and joining or offering a mesh are refused. Not with --relay, --direct-listen or --lan-listen
  --no-relay            for tests: keep no relay uplink, so only this computer and a direct listener reach the host
  --auto-update <ch>    stable or beta: update this binary from $DORIFACE_UPDATE_ORIGIN's signed manifest (default https://dori.ninehills.tech) and exit for the
                        service manager to restart it; off (the default) leaves updates to you
  --push-test-origin <origin>  for tests: also post web push notices to this push service origin (port 0: any port)
  --no-resume           bring no program back after a restart, and give terminals no OSC 7577 token
  --require-pq          refuse every X25519 handshake: devices connect only with the hybrid key exchange
  --version             print this host's version
  -h, --help            show this help

  $DORITERM_PROFILE     run a separate host, in its own mesh, beside the default one: its own state dir, hc session and
                        port, for every command (1-32 lowercase letters, digits and inner dashes)`;
