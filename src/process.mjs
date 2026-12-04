import { spawn, spawnSync } from "node:child_process"

function needsShell(exe) {
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(String(exe))
}

/**
 * `spawn(exe, args, { shell: true })` joins args with spaces and does not quote
 * them, so a prompt containing spaces would reach cmd.exe split apart. Pass the
 * prompt through a temp file instead would change the CLI contract; instead we
 * resolve npm `.cmd` shims to the real `.exe` in `findOpencode()`. This helper
 * stays as a last-resort fallback and quotes each argument.
 */
function quoteWinArg(value) {
  const text = String(value)
  if (!text) return '""'
  if (!/[\s"&|<>^()]/.test(text)) return text
  return `"${text.replace(/"/g, '\\"')}"`
}

function spawnCommand(exe, args, options) {
  if (!needsShell(exe)) return spawn(exe, args, options)
  const command = [exe, ...args].map(quoteWinArg).join(" ")
  return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", command], options)
}

const activeChildren = new Set()
let cleanupInstalled = false

function installCleanup() {
  if (cleanupInstalled) return
  cleanupInstalled = true
  const cleanup = () => {
    for (const child of activeChildren) killTree(child)
    activeChildren.clear()
  }
  process.once("exit", cleanup)
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ]) {
    process.once(signal, () => {
      cleanup()
      process.exit(code)
    })
  }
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
    let hardStop = null

    const child = spawnCommand(exe, args, {
      env,
      cwd,
      windowsHide: true,
      // A detached child leads its own process group on POSIX, so killTree can
      // take down the CLI's children as well (opencode spawns helpers).
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    })

    installCleanup()
    activeChildren.add(child)

    const finish = (code, error) => {
      if (settled) return
      settled = true
      activeChildren.delete(child)
      if (timer) clearTimeout(timer)
      if (hardStop) clearTimeout(hardStop)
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
      hardStop = setTimeout(() => finish(-1), 1200)
    }

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            killTree(child)
            hardStop = setTimeout(() => finish(-1), 1500)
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
    const child = spawnCommand(exe, args, { env, cwd, stdio: "inherit", windowsHide: false })
    child.on("error", () => resolve(-1))
    child.on("close", (code) => resolve(code ?? -1))
  })
}

/**
 * Replace this process with the target on POSIX when Node supports execve.
 *
 * A tmux pane runs `ocp`, which then runs `opencode`. If Codeman respawns the
 * pane, tmux signals the pane's process; a surviving `ocp` parent can keep an
 * orphaned OpenCode alive, still holding the old proxy and the session DB.
 * `execve` makes OpenCode the pane process itself, so the kill lands where it
 * should. Windows keeps the existing child + taskkill path (runInherit).
 */
export function runInheritExec(exe, args, options = {}) {
  const { env, cwd } = options
  if (process.platform === "win32" || typeof process.execve !== "function") {
    return runInherit(exe, args, { env, cwd })
  }

  return new Promise((resolve) => {
    try {
      if (cwd) process.chdir(cwd)
      process.execve(exe, [exe, ...args], env ?? process.env)
      // execve only returns by throwing; the resolve below is a safety net for
      // a runtime that silently fails to replace the image.
      resolve(-1)
    } catch (error) {
      console.error(`ocp: exec failed: ${error instanceof Error ? error.message : error}`)
      resolve(-1)
    }
  })
}

export function killTree(child) {
  if (!child || child.killed || !child.pid) return
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" })
    } catch {}
    return
  }
  try {
    process.kill(-child.pid, "SIGKILL")
  } catch {
    try {
      child.kill("SIGKILL")
    } catch {}
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
