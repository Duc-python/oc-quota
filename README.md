# oc-quota

Run OpenCode free-tier sessions through a proxy pool — one egress IP per session.

> **Fixed for Codeman + OCP 1.1.0: the wall that looked like an exhausted proxy.**
> A session id supplied by the caller (`--session ses_<custom>`) is created
> client-side. OpenCode's free tier rejects it with `provider.free-limit` before
> the first reply, on every proxy — rotating IPs cannot fix it. Let OpenCode's
> own server create the id instead:
>
> ```sh
> ocp tui --proxy host:port                  # OpenCode creates the session
> # or, for a controller that needs the id up front:
> SID=$(opencode --standalone api POST /api/session -d '{}' | jq -r .data.id)
> ocp tui --proxy host:port --session "$SID"
> ```
>
> Codeman does this automatically (OCP 1.1+). The same release stops forwarding
> `--model` to the TUI (OpenCode 2.4.x rejects it) and adds the JSON machine
> interface.

One command, any folder:

```
ocp                 open the TUI through the pool
ocp "prompt"        run a single prompt
ocp probe 10        check 10 proxies
```

Quick check: `npm test` (no dependencies required).

**English** · [Tiếng Việt](README.vi.md)

## Why this exists

OpenCode free tier is locked at two layers:

1. The server only answers the real OpenCode client. Raw requests from Node,
   curl or a browser are rejected, even with the same IP and headers.
2. OCP treats free-tier quota and rate limits as proxy-scoped: a real `429` or
   a genuine `You've used today's free messages` wall cools that proxy, and the
   next proxy gets another try. The allowance resets daily.

That is why the proxy has to be attached to **the OpenCode process itself**,
not to an outer fetch layer. This tool runs `opencode --standalone` with
`HTTPS_PROXY`, so every proxy is a real egress IP.

> `provider.free-limit` is not that wall. It means the session id came from the
> caller, not from OpenCode's server. See the box at the top; switching proxies
> will not help.

## Requirements

- Node.js 18 or newer
- OpenCode installed (`opencode` on `PATH`, or point to it with `--opencode`)
- OpenCode with the v2 `api` subcommand (`POST /api/session`) when a controller
  creates the session id; `ocp tui` without `--session` does not need it
- A proxy list

## Install

From this folder:

```sh
npm install -g .
```

From git:

```sh
npm install -g github:Duc-python/oc-quota
```

Verify:

```sh
ocp doctor
```

## Setup

```sh
ocp init --proxy-file /path/to/proxies.txt
```

This creates:

- `~/.config/ocp/config.json` — configuration
- `~/.config/ocp/proxies.txt` — a copy of the proxy list
- `~/.config/ocp/state.json` — cooldowns, created automatically on first run

Then:

```sh
ocp probe 10     # check that 10 proxies are alive
ocp list         # inspect state
ocp              # open the TUI
```

### From Codeman

Codeman with the OCP integration creates the OpenCode session on the server
before it starts the TUI, so you do not pass `--session` yourself.

1. Install OCP 1.1+ (`npm i -g oc-quota@latest`), then run
   `ocp init --proxy-file …`, `ocp probe 10`, `ocp doctor`.
2. In Codeman open **App Settings → OpenCode via OCP**: enable OCP, set the
   binary to `ocp`, leave the config dir empty for `~/.config/ocp`, turn on
   auto-rotate and keep the resume prompt `continue`.
3. Create an OpenCode session. On a real quota or transport wall Codeman reports
   the proxy (`limited`/`dead`), picks the next key, respawns the same
   server-created session id and sends `continue`.

## Proxy format

One proxy per line:

```
host:port
host:port:user:pass
user:pass@host:port
http://user:pass@host:port
socks5://user:pass@host:port
http://user:pass@[2001:db8::1]:8080
```

Lines starting with `#` are comments. Duplicate host:port entries are skipped.
The proxy and state files are written with `0600` permissions on POSIX.

## Commands

| Command | What it does |
|---|---|
| `ocp` | open the TUI through a live proxy |
| `ocp "prompt"` | run one prompt, rotating on 429 |
| `ocp list` | proxy + cooldown table (first 30 rows) |
| `ocp list --all` | print everything |
| `ocp scan [n\|all]` | fast TCP scan, no model calls |
| `ocp probe [n\|all]` | live probe, 10 by default |
| `ocp warp on\|off\|status\|rotate` | control Cloudflare WARP |
| `ocp init` | create config, import proxies |
| `ocp doctor` | check binary, pool, WARP |
| `ocp config` | print the active configuration |
| `ocp version` | version |

Common flags:

```
--model <id>          model for run/probe; the TUI uses OpenCode's own config
--proxy-file <path>   use a different proxy file for this run
--max-tries <n>       proxies to try for one prompt
--concurrency <n>     parallel probes
--timeout <seconds>   timeout per prompt run
--no-proxy            run directly (no proxy file needed)
--warp                enable WARP and add it to the pool for this run (run/tui)
--                    end of flags; everything after is the prompt
```

## Machine interface

Codeman (and any other controller) can drive the pool without screen-scraping:

```sh
ocp pick --json                     # {"ok":true,"proxy":{"key":"host:port"},"pool":{...}}
ocp pick --json --exclude host:port # skip the proxy that just failed
ocp report --json --proxy host:port --status limited --note "free messages"
ocp status --json                   # pool counters + per-key cooldowns
```

`pick`/`report`/`status` print one JSON object and exit 0 for a normal “no proxy”
answer; inspect `ok`. They return proxy **keys** (`host:port`) only — URLs and
credentials stay inside `ocp`, which reads the `0600` proxy file and injects the
environment into OpenCode.

A pinned TUI launch uses:

```sh
ocp tui --proxy host:port -- <extra opencode args>
# resume an id that OpenCode's own server created:
ocp tui --proxy host:port --session ses_<server-id> -- <extra opencode args>
```

The TUI does **not** forward `--model` (OpenCode 2.4.x rejects it on the TUI);
pick the model in OpenCode's own config/UI. `--session` must name a session that
OpenCode's server created (for example `opencode --standalone api POST
/api/session -d '{}'`). A fabricated `ses_<custom>` is rejected by the free tier
before the first reply, on every proxy; omit `--session` and OpenCode creates
one.

## Configuration

`~/.config/ocp/config.json` — every field has a default:

```json
{
  "model": "opencode/deepseek-v4.1-flash-free",
  "proxyFile": "C:\\Users\\me\\.config\\ocp\\proxies.txt",
  "stateFile": "C:\\Users\\me\\.config\\ocp\\state.json",
  "opencode": "auto",
  "maxTries": 6,
  "pickTries": 10,
  "concurrency": 6,
  "runTimeoutSec": 420,
  "probeTimeoutSec": 100,
  "limitCooldownMin": 360,
  "deadCooldownMin": 15,
  "warp": {
    "cli": "auto",
    "proxyUrl": "http://127.0.0.1:40000",
    "port": 40000
  }
}
```

Environment variables override the file:

```
OCP_MODEL
OCP_PROXY_FILE
OCP_STATE
OCP_OPENCODE
OCP_CONFIG_DIR
OPENCODE_BIN
```

## How it works

- `ocp` round-robins over the **whole list** (the cursor stays a global index,
  so it never drifts when the ready set shrinks), sets
  `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` (upper and lower case), and runs
  `opencode --standalone`. The `--standalone` flag is required: plain
  `opencode run` tends to hand work to a background service, and that service
  does not inherit the shell's environment.
- `ocp probe` runs each proxy in its own temp directory, config and database,
  so parallel probes do not fight over shared state.
- Results are classified as `ok`, `limited` (quota exhausted or 429), `dead`
  (broken proxy, timeout, auth failure) or `error`.
- A `limited` proxy rests for 6 hours; a `dead` proxy rests for 15 minutes. The
  cursor and cooldowns live in `state.json`, written atomically with `0600`.
- While running a prompt, `limited`/`dead` results move on to the next proxy,
  up to `maxTries` attempts.
- Before each run the proxy gets a 2.5 s TCP check. A proxy that does not open
  its port is marked `dead` and skipped, instead of being handed to OpenCode to
  retry 10 times.
- If the whole pool is `dead`, the tool sweeps all hosts in parallel and picks
  again — no need to run `ocp scan` by hand. **A proxy cooling down on
  `limited` is never marked `ok` by a sweep**, because an open port does not
  prove quota is left.
- `ocp scan` likewise only updates proxies that are not `limited`; a TCP scan
  cannot prove quota remains.
- OpenCode retries on network errors. The tool counts `retrying (attempt N)`
  lines and aborts on the second one, so a broken proxy costs seconds rather
  than minutes.
- On Windows, npm `.cmd` shims are resolved to the real `.exe`, so prompts with
  spaces or `%` are not mangled by `cmd.exe`.

## WARP

WARP can get past the client gate, but its IP is shared, so the bucket is
usually already exhausted. Treat it as a fallback, not a rotation source.

```sh
ocp warp on       # proxy mode on 127.0.0.1:40000, no system route change
ocp --warp "..."  # enable WARP, add it to the pool, run the prompt
ocp tui --warp    # enable WARP, then open the TUI
ocp warp off      # disconnect, back to tunnel mode
```

`ocp warp on` deliberately uses proxy mode. Turning on full tunnel mid-session
changes routes system-wide and drops open connections.

## Troubleshooting

**opencode binary not found** — install OpenCode, run
`ocp init --opencode <path>`, or set `OCP_OPENCODE`.

**no proxy ready** — everything is cooling down. Run `ocp list` to see how many
are `limited`/`dead`. Wait out the cooldown, add new proxies, or run
`ocp probe all` to re-check proxies whose cooldown has expired.

**`provider.free-limit` on every proxy** — this is the session id, not the
proxy. A client-minted `--session ses_<name>` is rejected before the first
reply. Run `ocp tui` without `--session`, or create the id with
`opencode --standalone api POST /api/session -d '{}'` and pass the returned
`ses_…`.

**Every proxy returns 429** — the IPs are out of daily quota. Those proxies keep
their 6-hour cooldown (a sweep will not reset them), so add more proxies or wait
for the 00:00 reset.

**Invalid credential / 401** — the proxy or its credentials are broken. The tool
marks it `dead` and rests it for 15 minutes instead of locking it for 6 hours
like a quota limit.

**`Retry due · attempt 3 · ECONNREFUSED`** — a proxy died mid-session. Since
1.0.2 the tool TCP-checks before every run, aborts after 2 OpenCode retries, and
re-sweeps the pool when no proxy accepts a connection. Sweeping 802 hosts takes
about 20 seconds.

**no reachable proxy** — no proxy accepts a connection. Run `ocp scan`, or load
a new list. The tool stops within seconds instead of waiting for OpenCode's 10
retries.

**Slow proxies** — public proxies often take 20–30 s per request. Use
`ocp probe` to filter and keep the fast ones.

## Notes

- Free-tier quota resets daily. OCP treats a real `429`/free-message wall as
  proxy-scoped and cools that proxy; a `provider.free-limit` for a client-minted
  session is not a quota signal.
- There is no way to change IP per request. Each proxy is one IP at a time.
- A proxy can see the destination host and TLS metadata. Use this for free tier
  only; never put paid keys behind this proxy layer.
- The source contains no proxies, keys or machine-specific paths.

## Development

```sh
npm run check   # node --check on every .mjs file
npm test        # node:test, no dependencies
```

CI (`.github/workflows/ci.yml`) runs both on Node 18, 20 and 22.

See [CHANGELOG.md](CHANGELOG.md) for releases.

## License

MIT. See `LICENSE`.
