#!/usr/bin/env node
import fs from "node:fs"
import { loadConfig } from "../src/config.mjs"
import {
  cmdList,
  cmdScan,
  cmdProbe,
  cmdRun,
  cmdTui,
  cmdWarp,
  cmdInit,
  cmdDoctor,
  cmdConfig,
} from "../src/commands.mjs"

const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"))

const KNOWN = new Set(["init", "doctor", "list", "ls", "scan", "probe", "run", "tui", "warp", "config", "help", "version"])

const argv = process.argv.slice(2)
const flags = {}
const positional = []
const unknown = []
let command = null

const take = (index) => argv[index + 1]

for (let index = 0; index < argv.length; index++) {
  const arg = argv[index]
  const lower = arg.toLowerCase()

  if (arg === "--") {
    positional.push(...argv.slice(index + 1))
    break
  } else if (arg === "--model" || lower === "-model") flags.model = take(index++)
  else if (arg === "--proxy-file" || lower === "-proxyfile") flags.proxyFile = take(index++)
  else if (arg === "--state" || lower === "-state") flags.stateFile = take(index++)
  else if (arg === "--opencode" || lower === "-opencode") flags.opencode = take(index++)
  else if (arg === "--max-tries" || lower === "-maxtries") flags.maxTries = Number(take(index++))
  else if (arg === "--timeout" || lower === "-timeout") flags.runTimeoutSec = Number(take(index++))
  else if (arg === "--probe-timeout" || lower === "-probetimeout") flags.probeTimeoutSec = Number(take(index++))
  else if (arg === "--concurrency" || lower === "-concurrency") flags.concurrency = Number(take(index++))
  else if (arg === "--probe-count" || lower === "-probecount") flags.probeCount = Number(take(index++))
  else if (arg === "--no-proxy" || lower === "-noproxy") flags.noProxy = true
  else if (arg === "--all" || lower === "-all") flags.all = true
  else if (arg === "--warp" || lower === "-warp") flags.warp = true
  else if (arg === "--help" || lower === "-help" || arg === "-h") flags.help = true
  else if (lower === "-list" || arg === "-l") command ??= "list"
  else if (lower === "-probe") command ??= "probe"
  else if (lower === "-tui") command ??= "tui"
  else if (!command && KNOWN.has(lower)) command = lower === "ls" ? "list" : lower
  else if (arg.startsWith("-")) unknown.push(arg)
  else positional.push(arg)
}

function usage() {
  console.log(`oc-quota ${pkg.version}

usage
  ocp                      open the TUI through the pool
  ocp "prompt"             run one prompt
  ocp run "prompt"         same, explicit
  ocp list                 show pool and cooldowns
  ocp list --all           show every proxy
  ocp scan [n|all]         fast TCP sweep, no model calls (default all)
  ocp probe [n|all]        live-check n proxies (default 10, "all" for every ready)
  ocp tui                  TUI through the pool
  ocp warp on|off|status|rotate
  ocp init [--proxy-file <path>] [--opencode <path>]
  ocp doctor               check install, binary, pool, WARP
  ocp config               show the active configuration

flags
  --model <id>             model id (default: opencode/deepseek-v4.1-flash-free)
  --proxy-file <path>      proxy list for this run
  --state <path>           state file for this run
  --opencode <path>        opencode binary
  --max-tries <n>          proxies tried for one prompt
  --concurrency <n>        parallel probes
  --timeout <seconds>      prompt timeout per attempt
  --probe-timeout <sec>    probe timeout per attempt
  --no-proxy               run direct, no proxy
  --warp                   start WARP and add it to the pool (run/tui)
  --                       end flags; everything after is the prompt

config   ~/.config/ocp/config.json
state    ~/.config/ocp/state.json
env      OCP_MODEL OCP_PROXY_FILE OCP_STATE OCP_OPENCODE OCP_CONFIG_DIR`)
}

if (flags.help) {
  usage()
  process.exit(0)
}

if (unknown.length) {
  console.error(`ocp: unknown flag${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}`)
  console.error("run: ocp --help")
  process.exit(1)
}

for (const [key, label] of [
  ["model", "--model"],
  ["proxyFile", "--proxy-file"],
  ["stateFile", "--state"],
  ["opencode", "--opencode"],
]) {
  if (key in flags && !flags[key]) {
    console.error(`ocp: ${label} needs a value`)
    process.exit(1)
  }
}

for (const [key, label] of [
  ["maxTries", "--max-tries"],
  ["concurrency", "--concurrency"],
  ["probeCount", "--probe-count"],
]) {
  if (key in flags && (!Number.isFinite(flags[key]) || flags[key] <= 0)) {
    console.error(`ocp: ${label} needs a positive number`)
    process.exit(1)
  }
}
for (const [key, label] of [
  ["runTimeoutSec", "--timeout"],
  ["probeTimeoutSec", "--probe-timeout"],
]) {
  if (key in flags && (!Number.isFinite(flags[key]) || flags[key] < 0)) {
    console.error(`ocp: ${label} needs a number of seconds`)
    process.exit(1)
  }
}

if (!command) command = positional.length ? "run" : "tui"

const isInit = command === "init"
const cliConfig = {}
if (flags.model) cliConfig.model = flags.model
if (flags.proxyFile && !isInit) cliConfig.proxyFile = flags.proxyFile
if (flags.stateFile) cliConfig.stateFile = flags.stateFile
if (flags.opencode) cliConfig.opencode = flags.opencode
if (Number.isFinite(flags.maxTries)) cliConfig.maxTries = flags.maxTries
if (Number.isFinite(flags.runTimeoutSec)) cliConfig.runTimeoutSec = flags.runTimeoutSec
if (Number.isFinite(flags.probeTimeoutSec)) cliConfig.probeTimeoutSec = flags.probeTimeoutSec
if (Number.isFinite(flags.concurrency)) cliConfig.concurrency = flags.concurrency

const cfg = loadConfig(cliConfig)

try {
  if (command === "list") {
    cmdList(cfg, { all: flags.all })
  } else if (command === "scan") {
    const raw = positional[0] ? positional[0] : "all"
    const count = raw === "all" ? Number.MAX_SAFE_INTEGER : Number(raw)
    const concurrency = Number.isFinite(flags.concurrency) ? flags.concurrency : 50
    await cmdScan(cfg, { count, concurrency })
  } else if (command === "probe") {
    const raw = flags.probeCount ?? (positional[0] ? positional[0] : 10)
    const count = raw === "all" ? Number.MAX_SAFE_INTEGER : Number(raw)
    process.exitCode = await cmdProbe(cfg, { count, concurrency: cfg.concurrency })
  } else if (command === "run") {
    const prompt = positional.join(" ").trim()
    if (!prompt) throw new Error("empty prompt")
    process.exitCode = await cmdRun(cfg, prompt, { noProxy: flags.noProxy, maxTries: cfg.maxTries, warp: flags.warp })
  } else if (command === "tui") {
    process.exitCode = await cmdTui(cfg, { warp: flags.warp })
  } else if (command === "warp") {
    process.exitCode = await cmdWarp(cfg, positional[0] || "status")
  } else if (command === "init") {
    process.exitCode = cmdInit(cfg, { proxyFile: flags.proxyFile || positional[0], opencode: flags.opencode })
  } else if (command === "doctor") {
    process.exitCode = await cmdDoctor(cfg)
  } else if (command === "config") {
    process.exitCode = cmdConfig(cfg)
  } else if (command === "version") {
    console.log(pkg.version)
  } else {
    usage()
    process.exitCode = 1
  }
} catch (error) {
  console.error(`ocp: ${error instanceof Error ? error.message : error}`)
  process.exitCode = 1
}
