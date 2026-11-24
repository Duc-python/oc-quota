import net from "node:net"

export function proxyAddress(proxy) {
  const url = new URL(proxy.url)
  return { host: url.hostname, port: Number(url.port || (url.protocol === "https:" ? 443 : 80)) }
}

export function tcpCheck(host, port, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let settled = false
    const socket = net.connect({ host, port })

    const done = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(value)
    }

    const timer = setTimeout(() => done(false), timeoutMs)
    socket.once("connect", () => done(true))
    socket.once("error", () => done(false))
    socket.once("timeout", () => done(false))
  })
}

export async function proxyAlive(proxy, timeoutMs = 3000) {
  const { host, port } = proxyAddress(proxy)
  return tcpCheck(host, port, timeoutMs)
}
