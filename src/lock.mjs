import fs from "node:fs"
import path from "node:path"

/**
 * Serialize read-modify-write access to the shared state file.
 *
 * `saveState` writes the whole JSON document, so two `ocp` processes that load
 * the same state, each mark a different proxy and save, would silently drop one
 * of the updates. Codeman creates and rotates sessions from several panes, and
 * a user can run `ocp` by hand at the same time, so the lock lives here rather
 * than in one caller.
 *
 * The lock is a sibling `.lock` file created with O_EXCL. A holder that dies
 * without unlinking it is recovered by the stale timeout; callers never hold
 * this across a long network probe, only across a load/mutate/save.
 */
const DEFAULT_TIMEOUT_MS = 5000
const DEFAULT_STALE_MS = 30000

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function withStateLock(stateFile, fn, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS
  const staleMs = Number(options.staleMs) || DEFAULT_STALE_MS
  const lockFile = `${stateFile}.lock`
  const started = Date.now()

  fs.mkdirSync(path.dirname(lockFile), { recursive: true })

  let fd = null
  while (fd === null) {
    try {
      fd = fs.openSync(lockFile, "wx", 0o600)
    } catch (error) {
      if (error?.code !== "EEXIST") throw error

      // A process that was killed between open() and unlink() leaves the file
      // behind. Age is the only signal available without a platform-specific
      // advisory lock; the holder's critical section is milliseconds.
      try {
        const stat = fs.statSync(lockFile)
        if (Date.now() - stat.mtimeMs > staleMs) {
          fs.rmSync(lockFile, { force: true })
          continue
        }
      } catch {
        // The holder removed it between EEXIST and stat; retry immediately.
        continue
      }

      if (Date.now() - started > timeoutMs) {
        throw new Error(`state lock timeout: ${lockFile}`)
      }
      await sleep(50)
    }
  }

  try {
    return await fn()
  } finally {
    try {
      fs.closeSync(fd)
    } catch {}
    try {
      fs.rmSync(lockFile, { force: true })
    } catch {}
  }
}
