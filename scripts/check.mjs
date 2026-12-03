import fs from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const files = []

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue
      walk(full)
    } else if (entry.name.endsWith(".mjs")) {
      files.push(full)
    }
  }
}

for (const dir of ["bin", "src", "test", "scripts"]) {
  const full = path.join(root, dir)
  if (fs.existsSync(full)) walk(full)
}

let failed = 0
for (const file of files.sort()) {
  const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit" })
  if (result.status !== 0) {
    console.error(`syntax error: ${path.relative(root, file)}`)
    failed++
  }
}

if (failed) process.exit(1)
console.log(`syntax ok: ${files.length} files`)
