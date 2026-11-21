import fs from "node:fs"
import { spawnSync } from "node:child_process"
import { runProcess, sleep } from "./process.mjs"

export function findWarp(cfg = {}) {
  const pinned = cfg.warp?.cli
  if (pinned && pinned !== "auto") return fs.existsSync(pinned) ? pinned : null

  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Cloudflare\\Cloudflare WARP\\warp-cli.exe",
          "C:\\Program Files (x86)\\Cloudflare\\Cloudflare WARP\\warp-cli.exe",
        ]
      : []

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }

  const tool = process.platform === "win32" ? "where" : "which"
  const result = spawnSync(tool, ["warp-cli"], { encoding: "utf8" })
  if (result.status === 0 && result.stdout) {
    const first = String(result.stdout).split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[0]
    if (first) return first
  }
  return null
}

function call(cli, args, timeoutMs = 60000) {
  return runProcess(cli, ["--accept-tos", ...args], { timeoutMs })
}

export async function warpStatus(cli) {
  return call(cli, ["status"], 20000)
}

export async function warpOn(cli, cfg) {
  await call(cli, ["mode", "proxy"])
  await call(cli, ["proxy", "port", String(cfg.warp.port)])
  await call(cli, ["connect"])
  await sleep(6000)
  return warpStatus(cli)
}

export async function warpOff(cli) {
  await call(cli, ["disconnect"])
  await call(cli, ["mode", "warp"])
  await sleep(2000)
  return warpStatus(cli)
}

export async function warpRotate(cli, cfg) {
  await call(cli, ["disconnect"])
  await sleep(1000)
  await call(cli, ["connect"])
  await sleep(6000)
  return warpStatus(cli)
}

export function egress(proxyUrl) {
  const result = spawnSync(
    "curl",
    ["-s", "--max-time", "25", "-x", proxyUrl, "https://www.cloudflare.com/cdn-cgi/trace"],
    { encoding: "utf8", timeout: 30000 },
  )
  if (result.status !== 0 || !result.stdout) return null
  const pick = (name) => {
    const match = String(result.stdout).match(new RegExp(`^${name}=(.*)$`, "m"))
    return match ? match[1].trim() : ""
  }
  return { ip: pick("ip"), warp: pick("warp"), colo: pick("colo") }
}
