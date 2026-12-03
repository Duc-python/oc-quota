import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { defaults, expandHome } from "../src/config.mjs"
import { writePrivate } from "../src/files.mjs"

test("defaults match the documented configuration", () => {
  const cfg = defaults()
  assert.equal(cfg.model, "opencode/deepseek-v4.1-flash-free")
  assert.equal(cfg.maxTries, 6)
  assert.equal(cfg.limitCooldownMin, 360)
  assert.equal(cfg.deadCooldownMin, 15)
})

test("expandHome expands ~ and ${ENV} placeholders", () => {
  assert.equal(expandHome("~"), os.homedir())
  assert.equal(expandHome("~/proxies.txt"), path.join(os.homedir(), "proxies.txt"))
  process.env.OCP_TEST_PATH = "/tmp/example"
  try {
    assert.equal(expandHome("${OCP_TEST_PATH}/proxies.txt"), "/tmp/example/proxies.txt")
  } finally {
    delete process.env.OCP_TEST_PATH
  }
})

test("loadConfig applies env overrides over defaults", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ocp-config-"))
  const previous = {
    OCP_CONFIG_DIR: process.env.OCP_CONFIG_DIR,
    OCP_MODEL: process.env.OCP_MODEL,
  }
  process.env.OCP_CONFIG_DIR = dir
  process.env.OCP_MODEL = "test/model"

  try {
    const mod = await import(`../src/config.mjs?isolated=${Date.now()}`)
    const cfg = mod.loadConfig()
    assert.equal(cfg.model, "test/model")
    assert.equal(cfg.proxyFile, path.join(dir, "proxies.txt"))
    assert.equal(cfg.stateFile, path.join(dir, "state.json"))
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("writePrivate writes atomically with 0600 on POSIX", { skip: process.platform === "win32" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ocp-files-"))
  const file = path.join(dir, "secret.json")
  try {
    writePrivate(file, '{"ok":true}\n')
    assert.equal(fs.readFileSync(file, "utf8"), '{"ok":true}\n')
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
