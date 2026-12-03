import fs from "node:fs"
import { writePrivate } from "./files.mjs"

export function loadState(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"))
    return { cursor: Number(raw.cursor) || 0, entries: raw.entries || {} }
  } catch {
    return { cursor: 0, entries: {} }
  }
}

export function saveState(file, state) {
  const entries = {}
  for (const key of Object.keys(state.entries).sort()) entries[key] = state.entries[key]
  const body = JSON.stringify({ cursor: state.cursor, entries }, null, 2) + "\n"
  writePrivate(file, body)
}

export function isCooling(entry, now = Date.now()) {
  return Boolean(entry && entry.until && Number(entry.until) > now)
}

export function isLimited(entry, now = Date.now()) {
  return Boolean(entry && entry.status === "limited" && isCooling(entry, now))
}

export function readyProxies(state, proxies, now = Date.now()) {
  return proxies.filter((proxy) => !isCooling(state.entries[proxy.key], now))
}

/**
 * Round-robin over the FULL proxy list. The cursor is an index into that list,
 * so a shrinking/growing ready set never makes it skip or repeat entries.
 */
export function pickProxy(state, proxies, now = Date.now()) {
  if (!proxies.length) return null
  const length = proxies.length
  const start = (((Number(state.cursor) || 0) % length) + length) % length

  for (let offset = 0; offset < length; offset++) {
    const index = (start + offset) % length
    const proxy = proxies[index]
    if (!isCooling(state.entries[proxy.key], now)) {
      state.cursor = (index + 1) % length
      return proxy
    }
  }
  return null
}

/**
 * Proxies a rescue sweep may probe. A proxy cooling on a QUOTA limit is left
 * alone: being TCP-reachable says nothing about its quota, and marking it "ok"
 * would erase the 6h cooldown and burn attempts on an exhausted IP.
 */
export function rescueCandidates(state, proxies, now = Date.now()) {
  return proxies.filter((proxy) => !isLimited(state.entries[proxy.key], now))
}

export function markProxy(state, proxy, status, note, cfg) {
  const now = Date.now()
  if (status === "ok") {
    state.entries[proxy.key] = { status: "ok", until: 0, note: "", last: now }
    return
  }
  const minutes = status === "limited" ? cfg.limitCooldownMin : cfg.deadCooldownMin
  state.entries[proxy.key] = {
    status,
    until: now + Number(minutes || 0) * 60000,
    note: String(note || ""),
    last: now,
  }
}
