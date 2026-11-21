export const C = {
  reset: "\x1b[0m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
}

export function color(text, code, enabled = Boolean(process.stdout.isTTY)) {
  return enabled ? `${code}${text}${C.reset}` : String(text)
}

export function table(rows) {
  if (!rows.length) return ""
  const widths = []
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] || 0, String(cell).length)
    })
  }
  return rows
    .map((row) => row.map((cell, index) => String(cell).padEnd(widths[index])).join("  ").trimEnd())
    .join("\n")
}

export function minutes(ms) {
  const value = Math.max(0, Number(ms) || 0) / 60000
  return value >= 10 ? `${Math.round(value)}m` : `${value.toFixed(1)}m`
}

export function statusText(status) {
  if (status === "ok") return color(status, C.green)
  if (status === "limited") return color(status, C.yellow)
  if (status === "dead" || status === "error") return color(status, C.red)
  return color(status, C.dim)
}
