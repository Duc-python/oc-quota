# Changelog

## 1.1.0 — 2026-12-04

### Added

- **Machine interface for Codeman and other clients.** `ocp pick --json` returns
  one ready proxy key (plus pool counters), `ocp report --json --proxy <key>
  --status ok|limited|dead` records a verdict, and `ocp status --json` prints
  the pool and per-entry cooldowns. All three exit 0 for a normal “no proxy”
  answer; clients inspect `ok`. Output never contains a proxy URL or credential.
- **Pinned TUI launches.** `ocp tui --proxy <key> --session <id> -- <args…>`
  runs OpenCode on one proxy with a deterministic session id. The TUI does not
  forward `--model` (OpenCode 2.4.x rejects it on the TUI); the model comes from
  OpenCode's own config/UI.
- **State locking.** Every read-modify-write of `state.json` takes
  `<state>.lock` (O_EXCL, 5 s wait, 30 s stale takeover), so concurrent probes
  and clients cannot lose cooldowns.
- **Linux exec launcher.** On POSIX, `ocp tui` uses `process.execve` where
  available so OpenCode replaces the wrapper and receives signals directly.

### Fixed

- **Client-minted TUI sessions are no longer mistaken for exhausted proxies.**
  Passing `--session ses_<custom>` creates the session client-side, and
  OpenCode's free tier rejects it with `provider.free-limit` before the first
  reply on every proxy. Omit `--session` (OpenCode creates the session), or pass
  an id created by `opencode --standalone api POST /api/session -d '{}'`.
  Codeman does this automatically. `--model` is also no longer forwarded to the
  TUI.

## 1.0.3 — 2026-12-03

### Fixed

- **Quota cooldowns are no longer erased by a TCP sweep.** `autoRescue()` and
  `ocp scan` used to mark every reachable proxy `ok`, including proxies cooling
  on a `limited` (6h) entry. Reachability does not prove quota; a sweep now
  skips limited proxies, and an all-limited pool reports it instead of burning
  attempts on exhausted IPs.
- **`--no-proxy` no longer requires a proxy file.** Direct runs work on a fresh
  machine without `ocp init`.
- **Auth failures get the short cooldown.** `Invalid credential` / `401` is
  classified `dead` (15 min) instead of `limited` (6h).
- **Round-robin cursor is a global index.** The old `cursor % ready.length`
  math skipped or repeated proxies whenever the ready set shrank.
- **Per-probe OpenCode config dirs.** Concurrent `ocp probe` workers no longer
  share one config directory.
- **`--warp` works for `run` too**, and WARP is added to the pool for that run
  (previously only `tui` turned it on).
- **Unknown flags are rejected**; `--` ends flag parsing so a prompt can start
  with `-`.
- **IPv6 and `socks4`/`socks5` proxies** are parsed, and ports are validated.
- **Windows npm `.cmd` shims resolve to the real `.exe`**, so prompts containing
  spaces or `%` are not mangled by `cmd.exe`.
- **Process trees are killed on POSIX** (detached process group), and the
  abort/timeout timers are cleared once the child settles.
- **Config, state and proxy files are written atomically with `0600`** on POSIX.

### Added

- `node:test` suite (31 tests), `npm run check`, and a CI workflow on Node
  18/20/22.
- English `README.md` as the primary documentation, with the Vietnamese
  translation in `README.vi.md`.
