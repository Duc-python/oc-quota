import fs from "node:fs"
import path from "node:path"

/**
 * Write a private file atomically (temp file + rename) with 0600 permissions.
 * Windows ignores the mode, but on POSIX this keeps proxy credentials and the
 * state file out of other accounts' reach.
 */
export function writePrivate(file, body) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const temp = path.join(
    dir,
    `.${path.basename(file)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  )
  fs.writeFileSync(temp, body, { mode: 0o600 })
  try {
    fs.chmodSync(temp, 0o600)
  } catch {}
  fs.renameSync(temp, file)
  try {
    fs.chmodSync(file, 0o600)
  } catch {}
}
