import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const bin = fileURLToPath(new URL("../bin/ocp.mjs", import.meta.url))

function run(...args) {
  return spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" })
}

test("ocp version prints the package version", () => {
  const result = run("version")
  assert.equal(result.status, 0)
  assert.match(result.stdout.trim(), /^\d+\.\d+\.\d+$/)
})

test("ocp --help prints usage", () => {
  const result = run("--help")
  assert.equal(result.status, 0)
  assert.match(result.stdout, /usage/)
  assert.match(result.stdout, /ocp probe/)
})

test("ocp rejects an unknown flag instead of treating it as a prompt", () => {
  const result = run("--nope")
  assert.equal(result.status, 1)
  assert.match(result.stderr, /unknown flag/)
})

test("ocp rejects a flag without its value", () => {
  const result = run("--model")
  assert.equal(result.status, 1)
  assert.match(result.stderr, /needs a value/)
})
