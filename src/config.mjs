import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const HOME = os.homedir()

export function expandHome(input) {
  if (!input) return input
  let out = String(input)
  if (out === "~") return HOME
  if (out.startsWith("~/") || out.startsWith("~\\")) out = path.join(HOME, out.slice(2))
  return out.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => process.env[name] ?? "")
}

export const CONFIG_DIR = path.resolve(
  expandHome(process.env.OCP_CONFIG_DIR || path.join(HOME, ".config", "ocp")),
)
export const CONFIG_PATH = path.join(CONFIG_DIR, "config.json")

export function defaults() {
  return {
    model: "opencode/deepseek-v4.1-flash-free",
    proxyFile: path.join(CONFIG_DIR, "proxies.txt"),
    stateFile: path.join(CONFIG_DIR, "state.json"),
    opencode: "auto",
    maxTries: 6,
    pickTries: 10,
    concurrency: 6,
    runTimeoutSec: 420,
    probeTimeoutSec: 100,
    limitCooldownMin: 360,
    deadCooldownMin: 15,
    warp: {
      cli: "auto",
      proxyUrl: "http://127.0.0.1:40000",
      port: 40000,
    },
  }
}

export function readConfigFile(file = CONFIG_PATH) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    return null
  }
}

export function loadConfig(cli = {}) {
  const base = defaults()
  const file = readConfigFile() || {}
  const cfg = { ...base, ...file }
  cfg.warp = { ...base.warp, ...(file.warp || {}) }

  if (process.env.OCP_MODEL) cfg.model = process.env.OCP_MODEL
  if (process.env.OCP_PROXY_FILE) cfg.proxyFile = expandHome(process.env.OCP_PROXY_FILE)
  if (process.env.OCP_STATE) cfg.stateFile = expandHome(process.env.OCP_STATE)
  if (process.env.OCP_OPENCODE) cfg.opencode = expandHome(process.env.OCP_OPENCODE)
  if (process.env.OCP_CONCURRENCY) cfg.concurrency = Number(process.env.OCP_CONCURRENCY) || cfg.concurrency

  for (const [key, value] of Object.entries(cli)) {
    if (value === undefined) continue
    if (key === "warp") cfg.warp = { ...cfg.warp, ...value }
    else cfg[key] = value
  }

  cfg.proxyFile = path.resolve(expandHome(cfg.proxyFile))
  cfg.stateFile = path.resolve(expandHome(cfg.stateFile))
  return cfg
}

export function saveConfig(patch) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true })
  const current = readConfigFile() || {}
  const next = { ...current, ...patch }
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2) + "\n")
  return CONFIG_PATH
}
