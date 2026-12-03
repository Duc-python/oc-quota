import test from "node:test"
import assert from "node:assert/strict"
import { classify, clean } from "../src/classify.mjs"

test("strips ANSI escapes", () => {
  assert.equal(clean("\x1b[31mred\x1b[0m"), "red")
})

test("classifies a successful probe reply", () => {
  assert.deepEqual(classify("hello\nok\n", 0, { expectOk: true }), { status: "ok", note: "reply" })
})

test("classifies free-tier quota exhaustion", () => {
  assert.equal(classify("Free usage limit reached", 1).status, "limited")
  assert.equal(classify("FreeUsageLimitError: quota", 1).status, "limited")
  assert.equal(classify("Connect a provider or subscribe to continue", 1).status, "limited")
})

test("classifies a generic rate limit as limited", () => {
  assert.deepEqual(classify("HTTP 429 Too Many Requests", 1), { status: "limited", note: "rate limit" })
})

test("classifies auth failures as dead, not a 6h quota cooldown", () => {
  assert.deepEqual(classify("Invalid credential", 1), { status: "dead", note: "auth" })
  assert.deepEqual(classify("authentication_error", 1), { status: "dead", note: "auth" })
})

test("classifies proxy failures and timeouts as dead", () => {
  assert.deepEqual(classify("ECONNREFUSED", 1), { status: "dead", note: "proxy" })
  assert.deepEqual(classify("407 Proxy Authentication Required", 1), { status: "dead", note: "proxy" })
  assert.deepEqual(classify("", -1, { timedOut: true }), { status: "dead", note: "timeout" })
})

test("classifies a clean exit as ok and anything else as error", () => {
  assert.deepEqual(classify("", 0), { status: "ok", note: "" })
  assert.deepEqual(classify("something went wrong", 2), { status: "error", note: "exit 2" })
})
