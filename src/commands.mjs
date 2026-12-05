import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { CONFIG_PATH, CONFIG_DIR, expandHome, saveConfig } from "./config.mjs"
import { writePrivate } from "./files.mjs"
import { withStateLock } from "./lock.mjs"
import { loadProxies } from "./proxies.mjs"
import {
  loadState,
  saveState,
  pickProxy,
  markProxy,
  isCooling,
  isLimited,
  readyProxies,
  rescueCandidates,
  poolSummary,
  stateEntries,
} from "./state.mjs"
import { findOpencode } from "./opencode.mjs"
import { runProcess, runInheritExec } from "./process.mjs"
import { classify, clean } from "./classify.mjs"
import { table, color, C, minutes, statusText } from "./ui.mjs"
import { findWarp, warpOn, warpOff, warpStatus, warpRotate, egress } from "./warp.mjs"
import { proxyAlive } from "./net.mjs"

const NO_PROXY = "localhost,127.0.0.1,::1"

function proxyEnv(proxy) {
  const env = { ...process.env, NO_PROXY, no_proxy: NO_PROXY }
  for (const key of ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"]) {
    if (proxy) env[key] = proxy.url
    else delete env[key]
  }
  return env
}

function requireOpencode(cfg) {
  const exe = findOpencode(cfg)
  if (!exe) {
    throw new Error("opencode binary not found. Install OpenCode or set OCP_OPENCODE.")
  }
  return exe
}

function requireProxies(cfg, { allowEmpty = false } = {}) {
  const { proxies, error } = loadProxies(cfg.proxyFile)
  if (error && !allowEmpty) throw new Error(`${error}\nrun: ocp init --proxy-file <path>`)
  if (!proxies.length && !allowEmpty) {
    throw new Error(`proxy list is empty: ${cfg.proxyFile}`)
  }
  return proxies
}

function probeConfig(model) {
  const modelID = String(model).includes("/") ? String(model).split("/").pop() : String(model)
  return JSON.stringify(
    {
      $schema: "https://opencode.ai/config.json",
      providers: {
        opencode: {
          name: "OpenCode",
          package: "@opencode/ai/providers/openai-compatible",
          settings: {
            baseURL: "https://opencode.ai/inference/openai/v1",
            apiKey: "public",
          },
          models: {
            [modelID]: {
              name: "probe",
              capabilities: {
                tools: true,
                input: ["text"],
                output: ["text"],
                reasoning: { supported: true },
              },
              limit: { context: 200000, output: 32000 },
            },
          },
        },
      },
    },
    null,
    2,
  )
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  const size = Math.max(1, Math.min(Number(limit) || 1, items.length))
  const workers = Array.from({ length: size }, async () => {
    while (true) {
      const index = next++
      if (index >= items.length) return
      results[index] = await fn(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * Load, mutate and save the state under the cross-process lock. `saveState`
 * rewrites the whole document, so every mutation path goes through here rather
 * than through a state object that may already be stale.
 */
async function updateState(cfg, mutate) {
  return withStateLock(cfg.stateFile, () => {
    const state = loadState(cfg.stateFile)
    const result = mutate(state)
    saveState(cfg.stateFile, state)
    return result
  })
}

async function readPool(cfg, proxies) {
  return withStateLock(cfg.stateFile, () => poolSummary(loadState(cfg.stateFile), proxies))
}

async function pickAlive(cfg, proxies, { exclude = [], attempts = cfg.pickTries || 8, timeoutMs = 2500 } = {}) {
  const excluded = new Set(exclude)
  for (let index = 0; index < attempts; index++) {
    const proxy = await withStateLock(cfg.stateFile, () => {
      const state = loadState(cfg.stateFile)
      const picked = pickProxy(state, proxies, Date.now(), excluded)
      // Persist the cursor even when the proxy turns out to be dead: the next
      // pick must start after it, not retry the same host forever.
      if (picked) saveState(cfg.stateFile, state)
      return picked
    })
    if (!proxy) return null
    if (await proxyAlive(proxy, timeoutMs)) {
      await updateState(cfg, (state) => markProxy(state, proxy, "ok", "", cfg))
      return proxy
    }
    await updateState(cfg, (state) => markProxy(state, proxy, "dead", "tcp", cfg))
    excluded.add(proxy.key)
    console.log(color(`  skip ${proxy.key} (no tcp)`, C.dim))
  }
  return null
}

async function autoRescue(cfg, proxies, { concurrency = 40, timeoutMs = 2500 } = {}) {
  // A rescue sweep is rare and bounded; holding the lock keeps the sweep's
  // `ok` marks from racing a concurrent pick. It never runs during a long
  // model call, only during TCP checks.
  return withStateLock(cfg.stateFile, async () => {
    const state = loadState(cfg.stateFile)
    const candidates = rescueCandidates(state, proxies)
    const skipped = proxies.length - candidates.length
    if (!candidates.length) {
      console.log(color(`  every proxy is cooling on a quota limit; nothing to rescue`, C.yellow))
      return 0
    }

    console.log(
      color(
        `  pool has no reachable proxy; sweeping ${candidates.length} hosts${skipped ? ` (skipping ${skipped} limited)` : ""}`,
        C.yellow,
      ),
    )
    const results = await mapLimit(candidates, concurrency, async (proxy) => {
      const alive = await proxyAlive(proxy, timeoutMs)
      if (alive) markProxy(state, proxy, "ok", "", cfg)
      return alive
    })
    saveState(cfg.stateFile, state)
    const alive = results.filter(Boolean).length
    console.log(color(`  sweep: ${alive}/${results.length} reachable`, alive ? C.green : C.red))
    return alive
  })
}

export async function cmdScan(cfg, { count, concurrency = 50, timeoutMs = 2500 } = {}) {
  const proxies = requireProxies(cfg)
  const batch = proxies.slice(0, count && count > 0 ? count : proxies.length)

  console.log(`tcp scan ${batch.length} proxies, ${Math.min(concurrency, batch.length)} at a time`)

  return withStateLock(cfg.stateFile, async () => {
    const state = loadState(cfg.stateFile)
    const results = await mapLimit(batch, concurrency, async (proxy, index) => {
      const alive = await proxyAlive(proxy, timeoutMs)
      // A TCP sweep proves reachability, not quota. Never erase a limited
      // cooldown: that would send the next prompt straight back into a 429.
      if (!isLimited(state.entries[proxy.key])) {
        markProxy(state, proxy, alive ? "ok" : "dead", alive ? "" : "tcp", cfg)
      }
      if (alive) console.log(color(`${String(index + 1).padStart(3)}/${batch.length} ${proxy.key} reachable`, C.green))
      return alive
    })

    saveState(cfg.stateFile, state)
    const alive = results.filter(Boolean).length
    console.log("")
    console.log(`tcp ${alive}/${results.length} reachable`)
    return alive
  })
}

export function cmdList(cfg, { all = false } = {}) {
  const { proxies, error } = loadProxies(cfg.proxyFile)
  const state = loadState(cfg.stateFile)
  const now = Date.now()

  console.log(`config    ${CONFIG_PATH}`)
  console.log(`model     ${cfg.model}`)
  console.log(`proxies   ${cfg.proxyFile}`)
  if (error) console.log(color(error, C.yellow))

  const limit = all ? proxies.length : 30
  const rows = [["proxy", "status", "cooldown"]]
  for (const proxy of proxies.slice(0, limit)) {
    const entry = state.entries[proxy.key]
    const cooling = isCooling(entry, now)
    rows.push([
      proxy.key,
      entry ? entry.status : "new",
      cooling ? minutes(entry.until - now) : "",
    ])
  }
  console.log("")
  console.log(rows.length > 1 ? table(rows) : "no proxies")
  if (!all && proxies.length > limit) {
    console.log(color(`... ${proxies.length - limit} more (ocp list --all)`, C.dim))
  }

  const ready = readyProxies(state, proxies, now).length
  const limited = proxies.filter((proxy) => isLimited(state.entries[proxy.key], now)).length
  console.log("")
  console.log(
    `${proxies.length} proxies, ${ready} ready, ${limited} limited, ${proxies.length - ready - limited} dead/other cooling`,
  )
}

function emitJson(value) {
  console.log(JSON.stringify(value))
}

function proxyFileFailure(cfg, error) {
  return {
    ok: false,
    error: "proxy_file",
    message: error,
    config: { proxyFile: cfg.proxyFile, stateFile: cfg.stateFile },
    pool: { total: 0, ready: 0, limited: 0, dead: 0, earliestCooldownAt: null },
  }
}

/**
 * Machine-readable proxy selection for Codeman. Returns only the proxy KEY:
 * the URL (with credentials) never leaves the proxy file. JSON mode exits 0
 * even when no proxy is ready so callers can parse `ok:false` without treating
 * a normal "pool exhausted" state as a process crash.
 */
export async function cmdPick(cfg, { exclude = [], json = false, attempts = 3, timeoutMs = 2500 } = {}) {
  const { proxies, error } = loadProxies(cfg.proxyFile)
  if (error) {
    const result = proxyFileFailure(cfg, error)
    if (json) emitJson(result)
    else console.error(`ocp: ${error}`)
    return json ? 0 : 1
  }
  if (!proxies.length) {
    const result = {
      ok: false,
      error: "no_proxies",
      config: { proxyFile: cfg.proxyFile, stateFile: cfg.stateFile },
      pool: { total: 0, ready: 0, limited: 0, dead: 0, earliestCooldownAt: null },
    }
    if (json) emitJson(result)
    else console.error(`ocp: proxy list is empty: ${cfg.proxyFile}`)
    return json ? 0 : 1
  }

  const excluded = new Set(exclude)
  let lastError = null

  for (let index = 0; index < Math.max(1, Number(attempts) || 3); index++) {
    const proxy = await withStateLock(cfg.stateFile, () => {
      const state = loadState(cfg.stateFile)
      const picked = pickProxy(state, proxies, Date.now(), excluded)
      if (picked) saveState(cfg.stateFile, state)
      return picked
    })
    if (!proxy) break

    if (await proxyAlive(proxy, timeoutMs)) {
      await updateState(cfg, (state) => markProxy(state, proxy, "ok", "", cfg))
      const pool = await readPool(cfg, proxies)
      const result = { ok: true, proxy: { key: proxy.key }, pool }
      if (json) emitJson(result)
      else console.log(proxy.key)
      return 0
    }

    await updateState(cfg, (state) => markProxy(state, proxy, "dead", "tcp", cfg))
    excluded.add(proxy.key)
    lastError = "tcp"
  }

  const pool = await readPool(cfg, proxies)
  const result = {
    ok: false,
    error: pool.ready > 0 ? "no_reachable_proxy" : "no_proxy_ready",
    lastError,
    config: { proxyFile: cfg.proxyFile, stateFile: cfg.stateFile },
    pool,
  }
  if (json) emitJson(result)
  else {
    console.error(
      pool.ready > 0
        ? "ocp: no reachable proxy; run: ocp scan, then ocp probe"
        : "ocp: no proxy ready (all cooling); wait for a cooldown or add proxies",
    )
  }
  return json ? 0 : 1
}

export async function cmdReport(cfg, { proxyKey, status, note = "", json = false } = {}) {
  const allowed = new Set(["ok", "limited", "dead"])
  if (!proxyKey) throw new Error("--proxy is required")
  if (!allowed.has(status)) throw new Error("--status must be ok, limited or dead")

  const { proxies, error } = loadProxies(cfg.proxyFile)
  if (error) {
    const result = proxyFileFailure(cfg, error)
    if (json) emitJson(result)
    else console.error(`ocp: ${error}`)
    return json ? 0 : 1
  }

  const proxy = proxies.find((item) => item.key === proxyKey)
  if (!proxy) {
    const result = { ok: false, error: "proxy_not_found", proxy: { key: proxyKey } }
    if (json) emitJson(result)
    else console.error(`ocp: proxy not found: ${proxyKey}`)
    return json ? 0 : 1
  }

  const safeNote = String(note).replace(/[\r\n]+/g, " ").trim().slice(0, 200)
  const entry = await updateState(cfg, (state) => {
    markProxy(state, proxy, status, safeNote, cfg)
    return state.entries[proxy.key]
  })

  const result = {
    ok: true,
    proxy: {
      key: proxy.key,
      status: entry.status,
      until: Number(entry.until) > 0 ? Number(entry.until) : null,
      note: entry.note ?? "",
    },
  }
  if (json) emitJson(result)
  else console.log(`${proxy.key} ${entry.status}${entry.until ? ` until ${new Date(entry.until).toISOString()}` : ""}`)
  return 0
}

export function cmdStatus(cfg, { json = false, all = false } = {}) {
  const { proxies, error } = loadProxies(cfg.proxyFile)
  const state = loadState(cfg.stateFile)
  const pool = poolSummary(state, proxies)
  const entries = stateEntries(state, proxies).filter(
    (entry) => all || entry.status !== "new" || entry.until !== null,
  )

  if (json) {
    emitJson({
      ok: !error,
      ...(error ? { error: "proxy_file", message: error } : {}),
      config: { model: cfg.model, proxyFile: cfg.proxyFile, stateFile: cfg.stateFile },
      pool,
      entries,
    })
    return 0
  }

  console.log(`config    ${CONFIG_PATH}`)
  console.log(`model     ${cfg.model}`)
  console.log(`proxies   ${cfg.proxyFile}`)
  if (error) console.log(color(error, C.yellow))
  console.log("")
  if (entries.length) {
    const rows = [["proxy", "status", "cooldown"]]
    for (const entry of entries) {
      rows.push([entry.key, entry.status, entry.until ? minutes(entry.until - Date.now()) : ""])
    }
    console.log(table(rows))
  } else {
    console.log("no proxy state yet")
  }
  console.log("")
  console.log(
    `${pool.total} proxies, ${pool.ready} ready, ${pool.limited} limited, ${pool.dead} dead/other cooling`,
  )
  return 0
}

export async function cmdProbe(cfg, { count, concurrency } = {}) {
  const exe = requireOpencode(cfg)
  const proxies = requireProxies(cfg)
  const state = loadState(cfg.stateFile)
  const now = Date.now()

  const ready = readyProxies(state, proxies, now)
  const batch = ready.slice(0, count && count > 0 ? count : ready.length)
  if (!batch.length) {
    console.log("no proxy ready; wait for cooldowns")
    return 0
  }

  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ocp-probe-"))

  console.log(
    `probing ${batch.length} of ${proxies.length}, ${Math.min(concurrency, batch.length)} at a time, ${cfg.probeTimeoutSec}s cap`,
  )

  try {
    const results = await mapLimit(batch, concurrency, async (proxy, index) => {
      if (!(await proxyAlive(proxy, 2500))) {
        await updateState(cfg, (fresh) => markProxy(fresh, proxy, "dead", "tcp", cfg))
        console.log(
          `${String(index + 1).padStart(2)}/${batch.length} ${proxy.key.padEnd(30)} ${statusText("dead").padEnd(10)} tcp unreachable`,
        )
        return { proxy: proxy.key, status: "dead", note: "tcp", seconds: 0, reply: "tcp unreachable" }
      }

      const dir = path.join(base, `p${index + 1}`)
      const configDir = path.join(dir, "config")
      fs.mkdirSync(configDir, { recursive: true })
      // Per-probe config dir: concurrent probes must not share opencode's
      // auth/session writes.
      fs.writeFileSync(path.join(configDir, "opencode.json"), probeConfig(cfg.model), { mode: 0o600 })

      const env = {
        ...proxyEnv(proxy),
        OPENCODE_CONFIG_DIR: configDir,
        OPENCODE_CONFIG_PROJECT_DISABLE: "1",
        OPENCODE_DB: path.join(dir, "oc.db"),
        OPENCODE_DISABLE_MODELS_FETCH: "1",
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_DISABLE_FILEWATCHER: "1",
        OPENCODE_LOG_LEVEL: "error",
      }

      const result = await runProcess(
        exe,
        ["run", "--standalone", "--model", cfg.model, "Reply with exactly: ok"],
        { env, cwd: dir, timeoutMs: cfg.probeTimeoutSec * 1000 },
      )
      const verdict = classify(`${result.stdout}\n${result.stderr}`, result.code, {
        timedOut: result.timedOut,
        expectOk: true,
      })

      await updateState(cfg, (fresh) => {
        // A concurrent probe may have marked this proxy limited while the model
        // call was in flight; a TCP/ok result must not erase that quota window.
        if (isLimited(fresh.entries[proxy.key]) && verdict.status === "ok") return
        markProxy(fresh, proxy, verdict.status, verdict.note, cfg)
      })

      const reply = clean(`${result.stdout} ${result.stderr}`).replace(/\s+/g, " ").trim().slice(0, 60)
      console.log(
        `${String(index + 1).padStart(2)}/${batch.length} ${proxy.key.padEnd(30)} ${statusText(verdict.status).padEnd(10)} ${Math.round(result.ms / 1000)}s`,
      )

      return { proxy: proxy.key, status: verdict.status, note: verdict.note, seconds: Math.round(result.ms / 1000), reply }
    })

    const order = { ok: 0, limited: 1, dead: 2, error: 3 }
    results.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || a.proxy.localeCompare(b.proxy))
    const rows = [["proxy", "status", "s", "reply"]]
    for (const item of results) rows.push([item.proxy, item.status, String(item.seconds), item.reply])

    console.log("")
    console.log(table(rows))
    const ok = results.filter((item) => item.status === "ok").length
    const limited = results.filter((item) => item.status === "limited").length
    console.log("")
    console.log(`TOTAL ${results.length}  ok ${ok}  limited ${limited}  dead ${results.length - ok - limited}`)
    return 0
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
}

async function addWarpProxy(cfg, proxies) {
  await cmdWarp(cfg, "on")
  const url = cfg.warp.proxyUrl
  if (!proxies.some((proxy) => proxy.url === url)) {
    proxies.unshift({ key: `warp:${url}`, url })
  }
}

export async function cmdRun(cfg, prompt, { noProxy = false, maxTries, warp = false } = {}) {
  if (!prompt) throw new Error("empty prompt")
  if (noProxy && warp) throw new Error("--no-proxy and --warp cannot be combined")
  const exe = requireOpencode(cfg)
  const proxies = noProxy ? [] : requireProxies(cfg, { allowEmpty: warp })
  if (warp) await addWarpProxy(cfg, proxies)
  const tries = Math.max(1, Number(maxTries) || cfg.maxTries)
  let last = null

  for (let attempt = 1; attempt <= tries; attempt++) {
    let proxy = null
    if (!noProxy) {
      proxy = await pickAlive(cfg, proxies, { attempts: cfg.pickTries || 8, timeoutMs: 2500 })
      if (!proxy) {
        const alive = await autoRescue(cfg, proxies)
        if (alive) proxy = await pickAlive(cfg, proxies, { attempts: cfg.pickTries || 8, timeoutMs: 2500 })
      }
      if (!proxy) {
        const pool = await readPool(cfg, proxies)
        throw new Error(
          pool.ready
            ? "no reachable proxy; run: ocp scan, then ocp probe"
            : "no proxy ready (all cooling); wait for a cooldown or add proxies",
        )
      }
    }

    console.log(color(`attempt ${attempt}/${tries} via ${proxy ? proxy.key : "direct"}`, C.dim))

    const result = await runProcess(exe, ["run", "--standalone", "--model", cfg.model, prompt], {
      env: proxyEnv(proxy),
      cwd: process.cwd(),
      timeoutMs: cfg.runTimeoutSec * 1000,
      onData: (chunk) => process.stdout.write(chunk),
      abortOn: (text) => (text.match(/Retry due|retrying \(attempt|ECONNREFUSED|ERR_PROXY_TUNNEL/gi) || []).length >= 2,
    })

    const verdict = classify(`${result.stdout}\n${result.stderr}`, result.code, {
      timedOut: result.timedOut,
      expectOk: false,
    })

    if (proxy) {
      await updateState(cfg, (state) => markProxy(state, proxy, verdict.status, verdict.note, cfg))
    }

    if (verdict.status === "ok") return 0

    last = verdict
    console.log(color(`  -> ${verdict.status} (${verdict.note}), next`, C.yellow))
    if (noProxy) break
  }

  console.error(color(`all attempts failed; last=${last ? `${last.status} (${last.note})` : "none"}`, C.red))
  return 1
}

/** Pure argv builder for `ocp tui`; exported so the forwarding contract is testable. */
export function buildTuiArgs({ sessionId, extraArgs = [] } = {}) {
  const args = ["--standalone"]
  // OpenCode 2.4.4's TUI accepts no --model flag (only `run` does); the model
  // is selected in OpenCode's own config/UI. Keep it out of the TUI argv.
  if (sessionId) args.push("--session", String(sessionId))
  for (const arg of extraArgs) args.push(String(arg))
  return args
}

export async function cmdTui(
  cfg,
  { warp = false, proxyKey = null, sessionId = null, model = null, extraArgs = [] } = {},
) {
  if (warp && proxyKey) throw new Error("--warp and --proxy cannot be combined")
  const exe = requireOpencode(cfg)
  const proxies = requireProxies(cfg, { allowEmpty: warp })
  if (warp) await addWarpProxy(cfg, proxies)

  let proxy = null
  if (proxyKey) {
    proxy = proxies.find((item) => item.key === proxyKey) || null
    if (!proxy) throw new Error(`proxy not found: ${proxyKey}`)
    const entry = await withStateLock(cfg.stateFile, () => loadState(cfg.stateFile).entries[proxyKey])
    if (isCooling(entry)) {
      const until = new Date(Number(entry.until)).toISOString()
      throw new Error(`proxy ${proxyKey} is cooling until ${until}`)
    }
    if (!(await proxyAlive(proxy, 2500))) {
      await updateState(cfg, (state) => markProxy(state, proxy, "dead", "tcp", cfg))
      throw new Error(`proxy unreachable: ${proxyKey}`)
    }
  } else {
    proxy = await pickAlive(cfg, proxies, { attempts: cfg.pickTries || 8, timeoutMs: 2500 })
    if (!proxy) {
      const alive = await autoRescue(cfg, proxies)
      if (alive) proxy = await pickAlive(cfg, proxies, { attempts: cfg.pickTries || 8, timeoutMs: 2500 })
    }
  }

  if (!proxy) {
    const pool = await readPool(cfg, proxies)
    throw new Error(
      pool.ready
        ? "no reachable proxy; run: ocp scan, then ocp probe"
        : "no proxy ready (all cooling); wait for a cooldown or add proxies",
    )
  }

  await updateState(cfg, (state) => markProxy(state, proxy, "ok", "", cfg))
  // stderr: a TUI's stdout belongs to the agent, and machine callers must be
  // able to parse their own output without this banner in the way.
  console.error(`TUI via ${proxy.key}`)

  const args = buildTuiArgs({ sessionId, extraArgs })
  return runInheritExec(exe, args, { env: proxyEnv(proxy), cwd: process.cwd() })
}

function printEgress(cfg) {
  const info = egress(cfg.warp.proxyUrl)
  if (!info) {
    console.log("egress unknown (curl missing or proxy not ready)")
    return
  }
  console.log(`egress ${info.ip}  warp=${info.warp}  colo=${info.colo}`)
}

function printWarpStatus(result) {
  const text = clean(`${result.stdout}${result.stderr}`).trim()
  console.log(text || "no output")
}

export async function cmdWarp(cfg, action = "status") {
  const cli = findWarp(cfg)
  if (!cli) throw new Error("warp-cli not found; install Cloudflare WARP")

  switch (action) {
    case "on":
      await warpOn(cli, cfg)
      printEgress(cfg)
      return 0
    case "off":
      printWarpStatus(await warpOff(cli))
      return 0
    case "rotate":
      await warpRotate(cli, cfg)
      printEgress(cfg)
      return 0
    case "status":
      printWarpStatus(await warpStatus(cli))
      return 0
    default:
      throw new Error(`unknown warp action: ${action} (use on, off, status, rotate)`)
  }
}

export function cmdInit(cfg, { proxyFile, opencode } = {}) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true })

  const exe = opencode ? path.resolve(expandHome(opencode)) : findOpencode(cfg)
  if (opencode && !fs.existsSync(exe)) throw new Error(`opencode binary not found: ${exe}`)

  if (proxyFile) {
    const source = path.resolve(expandHome(proxyFile))
    if (!fs.existsSync(source)) throw new Error(`proxy file not found: ${source}`)
    writePrivate(cfg.proxyFile, fs.readFileSync(source))
    console.log(`imported proxies -> ${cfg.proxyFile}`)
  } else if (!fs.existsSync(cfg.proxyFile)) {
    writePrivate(
      cfg.proxyFile,
      "# one per line\n# host:port\n# host:port:user:pass\n# user:pass@host:port\n# http://user:pass@[2001:db8::1]:8080\n",
    )
    console.log(`created empty proxy file: ${cfg.proxyFile}`)
  }

  const saved = saveConfig({
    model: cfg.model,
    proxyFile: cfg.proxyFile,
    stateFile: cfg.stateFile,
    opencode: exe || "auto",
    maxTries: cfg.maxTries,
    pickTries: cfg.pickTries,
    concurrency: cfg.concurrency,
    runTimeoutSec: cfg.runTimeoutSec,
    probeTimeoutSec: cfg.probeTimeoutSec,
    limitCooldownMin: cfg.limitCooldownMin,
    deadCooldownMin: cfg.deadCooldownMin,
    warp: cfg.warp,
  })

  const { proxies } = loadProxies(cfg.proxyFile)
  console.log(`config  ${saved}`)
  console.log(`opencode ${exe || "NOT FOUND"}`)
  console.log(`proxies ${proxies.length}`)
  console.log("")
  console.log("next:")
  console.log("  ocp probe       live-check the pool")
  console.log("  ocp list        show status")
  console.log("  ocp             open the TUI")
  return 0
}

export async function cmdDoctor(cfg) {
  const exe = findOpencode(cfg)
  console.log(`node       ${process.version} (${process.platform}/${process.arch})`)
  console.log(`config     ${CONFIG_PATH}${fs.existsSync(CONFIG_PATH) ? "" : " (missing; run ocp init)"}`)
  console.log(`opencode   ${exe || "NOT FOUND"}`)

  if (exe) {
    const version = await runProcess(exe, ["--version"], { timeoutMs: 20000 })
    const text = clean(`${version.stdout}${version.stderr}`).trim().split(/\r?\n/)[0]
    console.log(`version    ${text || "unknown"}`)
  }

  const { proxies, error } = loadProxies(cfg.proxyFile)
  if (error) {
    console.log(`proxies    ${error}`)
  } else {
    const state = loadState(cfg.stateFile)
    const ready = readyProxies(state, proxies).length
    console.log(`proxies    ${proxies.length} (${ready} ready, ${proxies.length - ready} cooling)`)
    console.log(`list       ${cfg.proxyFile}`)
    console.log(`state      ${cfg.stateFile}`)
  }

  const warpCli = findWarp(cfg)
  console.log(`warp-cli   ${warpCli || "not found"}`)
  if (warpCli) {
    const status = await warpStatus(warpCli)
    const first = clean(`${status.stdout}${status.stderr}`).trim().split(/\r?\n/)[0]
    console.log(`warp       ${first || "unknown"}`)
  }
  return 0
}

export function cmdConfig(cfg) {
  console.log(`config ${CONFIG_PATH}`)
  console.log(`state  ${cfg.stateFile}`)
  console.log(`proxies ${cfg.proxyFile}`)
  console.log("")
  console.log(JSON.stringify(cfg, null, 2))
  return 0
}
