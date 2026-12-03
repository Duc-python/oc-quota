import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"

function whichAll(name) {
  const tool = process.platform === "win32" ? "where" : "which"
  const result = spawnSync(tool, [name], { encoding: "utf8" })
  if (result.status !== 0 || !result.stdout) return []
  return String(result.stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function preferNative(paths) {
  if (process.platform !== "win32") return paths[0] || null
  for (const ext of [".exe", ".cmd", ".bat"]) {
    const hit = paths.find((p) => p.toLowerCase().endsWith(ext))
    if (hit) return hit
  }
  return paths[0] || null
}

/**
 * npm on Windows installs a `.cmd` shim that points at a real `.exe`. Resolving
 * it lets us spawn without a shell, which keeps prompts containing spaces,
 * quotes or `%` intact.
 */
function resolveCmdShim(cmdPath) {
  try {
    const text = fs.readFileSync(cmdPath, "utf8")
    const dir = path.dirname(cmdPath)
    const match = text.match(/"([^"\r\n]+\.exe)"/i)
    if (!match) return null
    const target = path.normalize(
      match[1]
        .replace(/%~?dp0%?\\?/gi, `${dir}${path.sep}`)
        .replace(/%([^%]+)%/g, (_, name) => process.env[name] ?? ""),
    )
    return fs.existsSync(target) ? target : null
  } catch {
    return null
  }
}

export function findOpencode(cfg = {}) {
  if (cfg.opencode && cfg.opencode !== "auto") {
    return fs.existsSync(cfg.opencode) ? cfg.opencode : null
  }
  if (process.env.OPENCODE_BIN && fs.existsSync(process.env.OPENCODE_BIN)) {
    return process.env.OPENCODE_BIN
  }

  const candidates =
    process.platform === "win32"
      ? [
          path.join(process.env.APPDATA || "", "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe"),
          path.join(process.env.APPDATA || "", "npm", "node_modules", "opencode-ai", "bin", "opencode.exe"),
          path.join(process.env.LOCALAPPDATA || "", "Programs", "opencode", "opencode.exe"),
        ]
      : [
          path.join(os.homedir(), ".local", "bin", "opencode"),
          path.join(os.homedir(), ".bun", "bin", "opencode"),
          "/usr/local/bin/opencode",
          "/opt/homebrew/bin/opencode",
        ]

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }

  const names = process.platform === "win32" ? ["opencode.exe", "opencode.cmd", "opencode"] : ["opencode"]
  for (const name of names) {
    const hit = preferNative(whichAll(name))
    if (!hit) continue
    if (/\.(cmd|bat)$/i.test(hit)) {
      const resolved = resolveCmdShim(hit)
      if (resolved) return resolved
    }
    return hit
  }

  return null
}
