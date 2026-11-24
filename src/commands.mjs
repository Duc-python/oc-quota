import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { CONFIG_PATH, CONFIG_DIR, expandHome, saveConfig } from "./config.mjs"
import { loadProxies } from "./proxies.mjs"
import { loadState, saveState, pickProxy, markProxy, isCooling, readyProxies } from "./state.mjs"
import { findOpencode } from "./opencode.mjs"
import { runProcess, runInherit, sleep } from "./process.mjs"
import { classify, clean } from "./classify.mjs"
import { table, color, C, minutes, statusText } from "./ui.mjs"
import { findWarp, warpOn, warpOff, warpStatus, warpRotate, egress } from "./warp.mjs"
import { proxyAlive } from "./net.mjs"

const NO_PROXY = "localhost,127.0.0.1,::1"

function proxyEnv(proxy) {
  const env = { ...process.env, NO_PROXY }
  if (proxy) {
    env.HTTPS_PROXY = proxy.url
    env.HTTP_PROXY = proxy.url
  } else {
    delete env.HTTPS_PROXY
    delete env.HTTP_PROXY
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
  if (error) throw new Error(`${error}\nrun: ocp init --proxy-file <path>`)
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

async function pickAlive(cfg, state, proxies, { attempts = cfg.pickTries || 8, timeoutMs = 2500 } = {}) {
  for (let index = 0; index < attempts; index++) {
    const proxy = pickProxy(state, proxies)
    if (!proxy) return null
    if (await proxyAlive(proxy, timeoutMs)) return proxy
    markProxy(state, proxy, "dead", "tcp", cfg)
    saveState(cfg.stateFile, state)
    console.log(color(`  skip ${proxy.key} (no tcp)`, C.dim))
  }
  return null
}

async function autoRescue(cfg, state, proxies, { concurrency = 40, timeoutMs = 2500 } = {}) {
  console.log(color(`  pool has no reachable proxy; sweeping ${proxies.length} hosts`, C.yellow))
  const results = await mapLimit(proxies, concurrency, async (proxy) => {
    const alive = await proxyAlive(proxy, timeoutMs)
    if (alive) markProxy(state, proxy, "ok", "", cfg)
    return alive
  })
  saveState(cfg.stateFile, state)
  const alive = results.filter(Boolean).length
  console.log(color(`  sweep: ${alive}/${results.length} reachable`, alive ? C.green : C.red))
  return alive
}

export async function cmdScan(cfg, { count, concurrency = 50, timeoutMs = 2500 } = {}) {
  const proxies = requireProxies(cfg)
  const state = loadState(cfg.stateFile)
  const batch = proxies.slice(0, count && count > 0 ? count : proxies.length)

  console.log(`tcp scan ${batch.length} proxies, ${Math.min(concurrency, batch.length)} at a time`)

  const results = await mapLimit(batch, concurrency, async (proxy, index) => {
    const alive = await proxyAlive(proxy, timeoutMs)
    markProxy(state, proxy, alive ? "ok" : "dead", alive ? "" : "tcp", cfg)
    if (alive) console.log(color(`${String(index + 1).padStart(3)}/${batch.length} ${proxy.key} reachable`, C.green))
    return alive
  })

  saveState(cfg.stateFile, state)
  const alive = results.filter(Boolean).length
  console.log("")
  console.log(`tcp ${alive}/${results.length} reachable`)
  return alive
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
  console.log("")
  console.log(`${proxies.length} proxies, ${ready} ready, ${proxies.length - ready} cooling`)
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
  const configDir = path.join(base, "config")
  fs.mkdirSync(configDir, { recursive: true })
  fs.writeFileSync(path.join(configDir, "opencode.json"), probeConfig(cfg.model))

  console.log(
    `probing ${batch.length} of ${proxies.length}, ${Math.min(concurrency, batch.length)} at a time, ${cfg.probeTimeoutSec}s cap`,
  )

  const results = await mapLimit(batch, concurrency, async (proxy, index) => {
    if (!(await proxyAlive(proxy, 2500))) {
      markProxy(state, proxy, "dead", "tcp", cfg)
      saveState(cfg.stateFile, state)
      console.log(`${String(index + 1).padStart(2)}/${batch.length} ${proxy.key.padEnd(30)} ${statusText("dead").padEnd(10)} tcp unreachable`)
      return { proxy: proxy.key, status: "dead", note: "tcp", seconds: 0, reply: "tcp unreachable" }
    }

    const dir = path.join(base, `p${index + 1}`)
    fs.mkdirSync(dir, { recursive: true })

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

    markProxy(state, proxy, verdict.status, verdict.note, cfg)
    saveState(cfg.stateFile, state)

    const reply = clean(`${result.stdout} ${result.stderr}`).replace(/\s+/g, " ").trim().slice(0, 60)
    console.log(
      `${String(index + 1).padStart(2)}/${batch.length} ${proxy.key.padEnd(30)} ${statusText(verdict.status).padEnd(10)} ${Math.round(result.ms / 1000)}s`,
    )

    return { proxy: proxy.key, status: verdict.status, note: verdict.note, seconds: Math.round(result.ms / 1000), reply }
  })

  fs.rmSync(base, { recursive: true, force: true })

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
}

export async function cmdRun(cfg, prompt, { noProxy = false, maxTries } = {}) {
  if (!prompt) throw new Error("empty prompt")
  const exe = requireOpencode(cfg)
  const proxies = requireProxies(cfg, { allowEmpty: noProxy })
  const state = loadState(cfg.stateFile)
  const tries = Math.max(1, Number(maxTries) || cfg.maxTries)
  let last = null

  for (let attempt = 1; attempt <= tries; attempt++) {
    let proxy = null
    if (!noProxy) {
      proxy = await pickAlive(cfg, state, proxies, { attempts: cfg.pickTries || 8, timeoutMs: 2500 })
      if (!proxy) {
        const alive = await autoRescue(cfg, state, proxies)
        if (alive) proxy = await pickAlive(cfg, state, proxies, { attempts: cfg.pickTries || 8, timeoutMs: 2500 })
      }
      if (!proxy) throw new Error("no reachable proxy; run: ocp scan, then ocp probe")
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
      markProxy(state, proxy, verdict.status, verdict.note, cfg)
      saveState(cfg.stateFile, state)
    }

    if (verdict.status === "ok") return 0

    last = verdict
    console.log(color(`  -> ${verdict.status} (${verdict.note}), next`, C.yellow))
    if (noProxy) break
  }

  console.error(color(`all attempts failed; last=${last ? `${last.status} (${last.note})` : "none"}`, C.red))
  return 1
}

export async function cmdTui(cfg) {
  const exe = requireOpencode(cfg)
  const proxies = requireProxies(cfg)
  const state = loadState(cfg.stateFile)
  let proxy = await pickAlive(cfg, state, proxies, { attempts: cfg.pickTries || 8, timeoutMs: 2500 })

  if (!proxy) {
    const alive = await autoRescue(cfg, state, proxies)
    if (alive) proxy = await pickAlive(cfg, state, proxies, { attempts: cfg.pickTries || 8, timeoutMs: 2500 })
  }

  if (!proxy) throw new Error("no reachable proxy; run: ocp scan, then ocp probe")

  markProxy(state, proxy, "ok", "", cfg)
  saveState(cfg.stateFile, state)
  console.log(`TUI via ${proxy.key}`)

  return runInherit(exe, ["--standalone"], { env: proxyEnv(proxy), cwd: process.cwd() })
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

  if (proxyFile) {
    const source = path.resolve(expandHome(proxyFile))
    if (!fs.existsSync(source)) throw new Error(`proxy file not found: ${source}`)
    fs.copyFileSync(source, cfg.proxyFile)
    console.log(`imported proxies -> ${cfg.proxyFile}`)
  } else if (!fs.existsSync(cfg.proxyFile)) {
    fs.mkdirSync(path.dirname(cfg.proxyFile), { recursive: true })
    fs.writeFileSync(
      cfg.proxyFile,
      "# one per line\n# host:port\n# host:port:user:pass\n# user:pass@host:port\n",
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
