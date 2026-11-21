const ANSI = /\x1b\[[0-9;]*m/g

export function clean(text) {
  return String(text ?? "").replace(ANSI, "")
}

const FREE_LIMIT = /Free usage limit reached|FreeUsageLimitError|Connect a provider or subscribe/i
const AUTH = /Invalid credential|authentication_error|\b401\b/i
const PROXY_DOWN = /ECONNREFUSED|Unable to connect|connection refused|ETIMEDOUT|\b407\b/i
const OK_LINE = /(^|\n)\s*ok\s*(\n|$)/i

export function classify(text, code, { timedOut = false, expectOk = false } = {}) {
  const body = clean(text)

  if (expectOk && OK_LINE.test(body)) return { status: "ok", note: "reply" }
  if (FREE_LIMIT.test(body)) return { status: "limited", note: "free limit" }
  if (AUTH.test(body)) return { status: "limited", note: "auth" }
  if (timedOut) return { status: "dead", note: "timeout" }
  if (PROXY_DOWN.test(body)) return { status: "dead", note: "proxy" }
  if (code === 0) return { status: "ok", note: "" }
  return { status: "error", note: `exit ${code}` }
}
