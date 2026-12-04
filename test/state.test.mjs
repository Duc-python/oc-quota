import test from "node:test"
import assert from "node:assert/strict"
import {
  pickProxy,
  markProxy,
  isCooling,
  isLimited,
  readyProxies,
  rescueCandidates,
  poolSummary,
  stateEntries,
} from "../src/state.mjs"

const cfg = { limitCooldownMin: 360, deadCooldownMin: 15 }
const proxies = [{ key: "a:1" }, { key: "b:2" }, { key: "c:3" }]
const fresh = () => ({ cursor: 0, entries: {} })

test("round-robins over the full list", () => {
  const state = fresh()
  assert.equal(pickProxy(state, proxies).key, "a:1")
  assert.equal(pickProxy(state, proxies).key, "b:2")
  assert.equal(pickProxy(state, proxies).key, "c:3")
  assert.equal(pickProxy(state, proxies).key, "a:1")
})

test("skips cooling proxies", () => {
  const state = fresh()
  markProxy(state, proxies[0], "dead", "tcp", cfg)
  assert.equal(pickProxy(state, proxies).key, "b:2")
  assert.equal(pickProxy(state, proxies).key, "c:3")
  assert.equal(pickProxy(state, proxies).key, "b:2")
})

test("cursor stays a global index when the ready set shrinks", () => {
  const state = fresh()
  state.cursor = 2 // next pick would be c:3
  markProxy(state, proxies[2], "dead", "tcp", cfg)
  assert.equal(pickProxy(state, proxies).key, "a:1")
  assert.equal(pickProxy(state, proxies).key, "b:2")
  assert.equal(pickProxy(state, proxies).key, "a:1")
})

test("returns null when every proxy is cooling", () => {
  const state = fresh()
  for (const proxy of proxies) markProxy(state, proxy, "dead", "tcp", cfg)
  assert.equal(pickProxy(state, proxies), null)
})

test("limited entries get the long cooldown and are excluded from rescue", () => {
  const state = fresh()
  markProxy(state, proxies[0], "limited", "free limit", cfg)
  const entry = state.entries["a:1"]
  assert.equal(isLimited(entry), true)
  assert.equal(isCooling(entry), true)
  assert.deepEqual(readyProxies(state, proxies).map((proxy) => proxy.key), ["b:2", "c:3"])
  assert.deepEqual(rescueCandidates(state, proxies).map((proxy) => proxy.key), ["b:2", "c:3"])
})

test("rescue keeps dead proxies eligible so a TCP sweep can revive them", () => {
  const state = fresh()
  markProxy(state, proxies[0], "dead", "tcp", cfg)
  assert.deepEqual(rescueCandidates(state, proxies).map((proxy) => proxy.key), ["a:1", "b:2", "c:3"])
})

test("a limited cooldown does not expire early", () => {
  const state = fresh()
  markProxy(state, proxies[0], "limited", "free limit", cfg)
  const entry = state.entries["a:1"]
  assert.equal(isCooling(entry, Date.now() + 60 * 60 * 1000), true)
  assert.equal(isCooling(entry, Date.now() + 361 * 60 * 1000), false)
})

test("dead entries come back after the short cooldown", () => {
  const state = fresh()
  markProxy(state, proxies[0], "dead", "tcp", cfg)
  const entry = state.entries["a:1"]
  assert.equal(isCooling(entry, Date.now() + 16 * 60 * 1000), false)
})

test("pickProxy skips excluded keys without marking them", () => {
  const state = fresh()
  const picked = pickProxy(state, proxies, Date.now(), new Set(["a:1"]))
  assert.equal(picked.key, "b:2")
  assert.equal(state.entries["a:1"], undefined)
})

test("poolSummary counts ready, limited and other cooling entries", () => {
  const state = fresh()
  markProxy(state, proxies[0], "limited", "free limit", cfg)
  markProxy(state, proxies[1], "dead", "tcp", cfg)
  const summary = poolSummary(state, proxies)
  assert.equal(summary.total, 3)
  assert.equal(summary.ready, 1)
  assert.equal(summary.limited, 1)
  assert.equal(summary.dead, 1)
  assert.ok(summary.earliestCooldownAt > Date.now())
})

test("stateEntries never includes a URL", () => {
  const state = fresh()
  markProxy(state, proxies[0], "limited", "free limit", cfg)
  const entries = stateEntries(state, proxies)
  assert.deepEqual(entries[0], {
    key: "a:1",
    status: "limited",
    until: state.entries["a:1"].until,
    note: "free limit",
  })
})
