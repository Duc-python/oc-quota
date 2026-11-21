import fs from "node:fs"
import path from "node:path"

export function loadState(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"))
    return { cursor: Number(raw.cursor) || 0, entries: raw.entries || {} }
  } catch {
    return { cursor: 0, entries: {} }
  }
}

export function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const entries = {}
  for (const key of Object.keys(state.entries).sort()) entries[key] = state.entries[key]
  fs.writeFileSync(file, JSON.stringify({ cursor: state.cursor, entries }, null, 2) + "\n")
}

export function isCooling(entry, now = Date.now()) {
  return Boolean(entry && entry.until && Number(entry.until) > now)
}

export function readyProxies(state, proxies, now = Date.now()) {
  return proxies.filter((proxy) => !isCooling(state.entries[proxy.key], now))
}

export function pickProxy(state, proxies, now = Date.now()) {
  const ready = readyProxies(state, proxies, now)
  if (ready.length === 0) return null
  const index = Math.abs(Number(state.cursor) || 0) % ready.length
  state.cursor = (index + 1) % ready.length
  return ready[index]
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
