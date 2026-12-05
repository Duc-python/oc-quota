import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { buildTuiArgs } from "../src/commands.mjs"
import { withStateLock } from "../src/lock.mjs"

const bin = fileURLToPath(new URL("../bin/ocp.mjs", import.meta.url))

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ocp-machine-"))
}

function writeProxies(dir, lines) {
  const file = path.join(dir, "proxies.txt")
  fs.writeFileSync(file, lines.join("\n") + "\n")
  return file
}

function run(args, env) {
  return spawnSync(process.execPath, [bin, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  })
}

function runAsync(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("close", (code) => resolve({ code, stdout, stderr }))
  })
}

function listen() {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }))
  })
}

function close(server) {
  return new Promise((resolve) => server.close(resolve))
}

test("buildTuiArgs forwards session and extra args after --standalone, never --model", () => {
  assert.deepEqual(buildTuiArgs(), ["--standalone"])
  // OpenCode 2.4.4's TUI rejects --model; a caller-supplied model must not leak out.
  assert.deepEqual(buildTuiArgs({ model: "opencode/x", sessionId: "ses_abc", extraArgs: ["--auto"] }), [
    "--standalone",
    "--session",
    "ses_abc",
    "--auto",
  ])
})

test("pick --json returns the key and never the proxy URL", async () => {
  const dir = tempDir()
  const { server, port } = await listen()
  try {
    const proxyFile = writeProxies(dir, [`127.0.0.1:${port}`])
    const stateFile = path.join(dir, "state.json")
    const env = { OCP_CONFIG_DIR: dir, OCP_PROXY_FILE: proxyFile, OCP_STATE: stateFile }

    const result = run(["pick", "--json"], env)
    assert.equal(result.status, 0, result.stderr)
    const payload = JSON.parse(result.stdout)
    assert.equal(payload.ok, true)
    assert.equal(payload.proxy.key, `127.0.0.1:${port}`)
    assert.equal(payload.proxy.url, undefined)
    assert.equal(payload.pool.ready, 1)
    assert.equal(JSON.stringify(payload).includes("127.0.0.1:" + port), true)
    assert.equal(JSON.stringify(payload).includes("@"), false)
  } finally {
    await close(server)
  }
})

test("pick --json reports no reachable proxy without failing the process", async () => {
  const dir = tempDir()
  const { server, port } = await listen()
  await close(server)

  const proxyFile = writeProxies(dir, [`127.0.0.1:${port}`])
  const stateFile = path.join(dir, "state.json")
  const env = { OCP_CONFIG_DIR: dir, OCP_PROXY_FILE: proxyFile, OCP_STATE: stateFile }

  const result = run(["pick", "--json"], env)
  assert.equal(result.status, 0, result.stderr)
  const payload = JSON.parse(result.stdout)
  assert.equal(payload.ok, false)
  assert.match(payload.error, /no_(reachable_proxy|proxy_ready)/)
  assert.equal(payload.pool.ready, 0)
  assert.equal(payload.pool.dead, 1)
})

test("pick --exclude skips a key", async () => {
  const dir = tempDir()
  const first = await listen()
  const second = await listen()
  try {
    const proxyFile = writeProxies(dir, [`127.0.0.1:${first.port}`, `127.0.0.1:${second.port}`])
    const stateFile = path.join(dir, "state.json")
    const env = { OCP_CONFIG_DIR: dir, OCP_PROXY_FILE: proxyFile, OCP_STATE: stateFile }

    const result = run(["pick", "--json", "--exclude", `127.0.0.1:${first.port}`], env)
    assert.equal(result.status, 0, result.stderr)
    const payload = JSON.parse(result.stdout)
    assert.equal(payload.ok, true)
    assert.equal(payload.proxy.key, `127.0.0.1:${second.port}`)
  } finally {
    await close(first.server)
    await close(second.server)
  }
})

test("report and status round-trip without exposing URLs", () => {
  const dir = tempDir()
  const proxyFile = writeProxies(dir, ["127.0.0.1:1", "127.0.0.1:2"])
  const stateFile = path.join(dir, "state.json")
  const env = { OCP_CONFIG_DIR: dir, OCP_PROXY_FILE: proxyFile, OCP_STATE: stateFile }

  const report = run(
    ["report", "--json", "--proxy", "127.0.0.1:1", "--status", "limited", "--note", "free limit\nretry"],
    env,
  )
  assert.equal(report.status, 0, report.stderr)
  const reported = JSON.parse(report.stdout)
  assert.equal(reported.ok, true)
  assert.equal(reported.proxy.status, "limited")
  assert.equal(reported.proxy.note, "free limit retry")
  assert.ok(reported.proxy.until > Date.now())

  const status = run(["status", "--json"], env)
  assert.equal(status.status, 0, status.stderr)
  const payload = JSON.parse(status.stdout)
  assert.equal(payload.ok, true)
  assert.equal(payload.pool.limited, 1)
  assert.equal(payload.entries.find((entry) => entry.key === "127.0.0.1:1").status, "limited")
  assert.equal(JSON.stringify(payload).includes("http"), false)
})

test("report rejects an unknown proxy in JSON mode", () => {
  const dir = tempDir()
  const proxyFile = writeProxies(dir, ["127.0.0.1:1"])
  const stateFile = path.join(dir, "state.json")
  const env = { OCP_CONFIG_DIR: dir, OCP_PROXY_FILE: proxyFile, OCP_STATE: stateFile }

  const result = run(["report", "--json", "--proxy", "127.0.0.1:9", "--status", "limited"], env)
  assert.equal(result.status, 0, result.stderr)
  const payload = JSON.parse(result.stdout)
  assert.equal(payload.ok, false)
  assert.equal(payload.error, "proxy_not_found")
})

test("two concurrent reports keep both entries (cross-process state lock)", async () => {
  const dir = tempDir()
  const proxyFile = writeProxies(dir, ["127.0.0.1:1", "127.0.0.1:2"])
  const stateFile = path.join(dir, "state.json")
  const env = { OCP_CONFIG_DIR: dir, OCP_PROXY_FILE: proxyFile, OCP_STATE: stateFile }

  const [first, second] = await Promise.all([
    runAsync(["report", "--json", "--proxy", "127.0.0.1:1", "--status", "limited"], env),
    runAsync(["report", "--json", "--proxy", "127.0.0.1:2", "--status", "dead"], env),
  ])
  assert.equal(first.code, 0, first.stderr)
  assert.equal(second.code, 0, second.stderr)

  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"))
  assert.equal(state.entries["127.0.0.1:1"].status, "limited")
  assert.equal(state.entries["127.0.0.1:2"].status, "dead")
})

test("withStateLock serializes overlapping critical sections", async () => {
  const dir = tempDir()
  const stateFile = path.join(dir, "state.json")
  const events = []

  const work = (name) =>
    withStateLock(stateFile, async () => {
      events.push(`${name}:start`)
      await new Promise((resolve) => setTimeout(resolve, 40))
      events.push(`${name}:end`)
    })

  await Promise.all([work("a"), work("b")])
  assert.deepEqual(events, ["a:start", "a:end", "b:start", "b:end"])
})

test("tui rejects an unsafe session id before spawning opencode", () => {
  const dir = tempDir()
  const proxyFile = writeProxies(dir, ["127.0.0.1:1"])
  const env = { OCP_CONFIG_DIR: dir, OCP_PROXY_FILE: proxyFile, OCP_STATE: path.join(dir, "state.json") }
  const result = run(["tui", "--session", "bad id"], env)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /invalid session id/)
})
