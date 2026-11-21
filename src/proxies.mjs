import fs from "node:fs"

export function parseProxyLine(line) {
  let raw = String(line ?? "").trim()
  if (!raw || raw.startsWith("#")) return null

  let scheme = "http"
  const schemeMatch = raw.match(/^([a-zA-Z][\w+.-]*):\/\/(.*)$/)
  if (schemeMatch) {
    scheme = schemeMatch[1].toLowerCase()
    raw = schemeMatch[2]
  }

  let user = null
  let pass = null
  let host = null
  let port = null

  if (raw.includes("@")) {
    const at = raw.lastIndexOf("@")
    const creds = raw.slice(0, at).split(":")
    const hostPort = raw.slice(at + 1).split(":")
    user = creds[0]
    pass = creds.slice(1).join(":")
    host = hostPort[0]
    port = hostPort[1]
  } else {
    const parts = raw.split(":")
    if (parts.length === 4) {
      host = parts[0]
      port = parts[1]
      user = parts[2]
      pass = parts[3]
    } else if (parts.length === 2) {
      host = parts[0]
      port = parts[1]
    }
  }

  if (!host || !port) return null

  const auth = user ? `${encodeURIComponent(user)}:${encodeURIComponent(pass ?? "")}@` : ""
  return {
    key: `${host}:${port}`,
    url: `${scheme}://${auth}${host}:${port}`,
  }
}

export function loadProxies(file) {
  if (!file || !fs.existsSync(file)) {
    return { proxies: [], error: `proxy file not found: ${file}` }
  }

  const seen = new Set()
  const proxies = []
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const proxy = parseProxyLine(line)
    if (!proxy || seen.has(proxy.key)) continue
    seen.add(proxy.key)
    proxies.push(proxy)
  }
  return { proxies, error: null }
}
