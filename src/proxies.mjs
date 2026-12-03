import fs from "node:fs"

const VALID_SCHEMES = new Set(["http", "https", "socks4", "socks4a", "socks5", "socks5h"])

function splitHostPort(text) {
  const raw = String(text ?? "").trim()
  if (!raw) return null

  // [2001:db8::1]:8080
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]")
    if (end < 0) return null
    const host = raw.slice(1, end)
    const rest = raw.slice(end + 1)
    if (!rest.startsWith(":")) return null
    return { host, port: rest.slice(1) }
  }

  const index = raw.lastIndexOf(":")
  if (index <= 0) return null
  return { host: raw.slice(0, index), port: raw.slice(index + 1) }
}

function validPort(port) {
  const value = Number(port)
  return Number.isInteger(value) && value > 0 && value <= 65535
}

export function parseProxyLine(line) {
  let raw = String(line ?? "").trim()
  if (!raw || raw.startsWith("#")) return null

  let scheme = "http"
  const schemeMatch = raw.match(/^([a-zA-Z][\w+.-]*):\/\/(.*)$/)
  if (schemeMatch) {
    scheme = schemeMatch[1].toLowerCase()
    if (!VALID_SCHEMES.has(scheme)) return null
    raw = schemeMatch[2]
  }

  let user = null
  let pass = null
  let host = null
  let port = null

  const at = raw.lastIndexOf("@")
  const userInfo = at >= 0 ? raw.slice(0, at) : null
  const afterAt = at >= 0 ? splitHostPort(raw.slice(at + 1)) : null

  if (userInfo !== null && afterAt && validPort(afterAt.port)) {
    const creds = userInfo.split(":")
    user = creds[0]
    pass = creds.slice(1).join(":")
    host = afterAt.host
    port = afterAt.port
  } else if (raw.startsWith("[")) {
    // [host]:port or [host]:port:user:pass
    const end = raw.indexOf("]")
    if (end < 0) return null
    const rest = raw.slice(end + 1)
    if (!rest.startsWith(":")) return null
    const restParts = rest.slice(1).split(":")
    host = raw.slice(1, end)
    port = restParts[0]
    if (restParts.length >= 3) {
      user = restParts[1]
      pass = restParts.slice(2).join(":")
    } else if (restParts.length !== 1) {
      return null
    }
  } else {
    const parts = raw.split(":")
    if (parts.length >= 4) {
      // host:port:user:pass (a password may contain colons)
      host = parts[0]
      port = parts[1]
      user = parts[2]
      pass = parts.slice(3).join(":")
    } else {
      const parsed = splitHostPort(raw)
      if (!parsed) return null
      host = parsed.host
      port = parsed.port
    }
  }

  if (!host || !validPort(port)) return null

  const auth = user ? `${encodeURIComponent(user)}:${encodeURIComponent(pass ?? "")}@` : ""
  const keyHost = host.toLowerCase()
  return {
    key: host.includes(":") ? `[${keyHost}]:${port}` : `${keyHost}:${port}`,
    url: `${scheme}://${auth}${host.includes(":") ? `[${host}]` : host}:${port}`,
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
