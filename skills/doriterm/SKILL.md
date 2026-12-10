---
name: doriterm
description: "Use when working with Doriterm, herdr-core (hc), or doriface-host: managing persistent terminals across local and mesh machines, reading or messaging terminals, pairing devices, or checking host and mesh status."
metadata:
  version: "unreleased"
---

# Doriterm

Doriterm pairs two local tools on each machine:

- `hc` (herdr-core) manages persistent terminals locally and across mesh machines. If `$HC_TERMINAL_ID` is set, you are running inside `hc` at that terminal address.
- `doriface-host` maintains the encrypted relay uplink, device pairing, and mesh membership.

## Authoritative references

Always consult the installed binaries for exact flags and subcommands:

- `hc --skill` — full manual for the installed `hc` binary
- `doriface-host --help` — host, mesh, pairing, and skill subcommands

## Common commands

```sh
hc --skill                                                  # full hc manual
hc ls                                                       # list live terminals
hc run --bg --outlive-parent --name work --cwd ~/repo -- <cmd>
hc read work --lines 80                                     # inspect terminal output
hc wait work                                                # wait for state/exit (avoid sleep loops)
hc exec --on <machine> -- <cmd>                             # run a command on a mesh machine
hc kill work && hc rm work                                  # clean up a terminal you started
doriface-host --help                                        # host command reference
doriface-host mesh status                                   # relay and mesh status
doriface-host pair                                          # pair a phone or browser
```

## Safety boundaries

- **Only touch terminals you started or were explicitly named.** `hc ls` includes the user's own terminals and other sessions; never send input to, kill, or remove terminals you do not own.
- **Do not stop or restart `hc` or `doriface-host` unless explicitly asked.** `hc server stop`, `hc server restart`, and host restarts disrupt all running terminals on that machine.
- **Never expose mesh join links or host keys.** Keep join links and host state out of stdout, logs, and command-line arguments; pass join links via a private file (`--from-file`) or stdin and delete temporary files after use.
- **Confirm destructive mesh changes first.** `doriface-host mesh revoke` and `mesh leave` are irreversible.

## Over MCP

When connected via MCP, call the `doriterm` tool with `hc`-style `args` (or `["skill"]` to read this document). `read` scope can read files accessible to the host user (excluding host private state), and `act` scope can execute commands as the host user.
