import { spawn, spawnSync } from "node:child_process"

function needsShell(exe) {
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(String(exe))
}

export function runProcess(exe, args, options = {}) {
  const { env, cwd, timeoutMs = 0, onData = null, abortOn = null } = options

  return new Promise((resolve) => {
    const started = Date.now()
    let stdout = ""
    let stderr = ""
    let timedOut = false
    let aborted = false
    let settled = false

    const child = spawn(exe, args, {
      env,
      cwd,
      windowsHide: true,
      shell: needsShell(exe),
      stdio: ["ignore", "pipe", "pipe"],
    })

    const finish = (code, error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({
        code: code ?? -1,
        timedOut,
        aborted,
        stdout,
        stderr,
        error: error ?? null,
        ms: Date.now() - started,
      })
    }

    const maybeAbort = () => {
      if (aborted || !abortOn) return
      if (!abortOn(stdout + stderr)) return
      aborted = true
      killTree(child)
      setTimeout(() => finish(-1), 1200)
    }

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            killTree(child)
            setTimeout(() => finish(-1), 1500)
          }, timeoutMs)
        : null

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString()
      stdout += text
      if (onData) onData(text)
      maybeAbort()
    })
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString()
      stderr += text
      if (onData) onData(text)
      maybeAbort()
    })

    child.on("error", (error) => finish(-1, error))
    child.on("close", (code) => finish(code))
  })
}

export function runInherit(exe, args, options = {}) {
  const { env, cwd } = options
  return new Promise((resolve) => {
    const child = spawn(exe, args, { env, cwd, stdio: "inherit", windowsHide: false, shell: needsShell(exe) })
    child.on("error", () => resolve(-1))
    child.on("close", (code) => resolve(code ?? -1))
  })
}

export function killTree(child) {
  if (!child || child.killed) return
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" })
    } catch {}
    return
  }
  try {
    child.kill("SIGKILL")
  } catch {}
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
