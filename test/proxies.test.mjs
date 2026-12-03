import test from "node:test"
import assert from "node:assert/strict"
import { parseProxyLine } from "../src/proxies.mjs"

test("parses host:port", () => {
  assert.deepEqual(parseProxyLine("1.2.3.4:8080"), { key: "1.2.3.4:8080", url: "http://1.2.3.4:8080" })
})

test("parses host:port:user:pass", () => {
  assert.deepEqual(parseProxyLine("1.2.3.4:8080:alice:s3cret"), {
    key: "1.2.3.4:8080",
    url: "http://alice:s3cret@1.2.3.4:8080",
  })
})

test("keeps colons inside a host:port:user:pass password", () => {
  assert.deepEqual(parseProxyLine("1.2.3.4:8080:alice:p@ss:word"), {
    key: "1.2.3.4:8080",
    url: "http://alice:p%40ss%3Aword@1.2.3.4:8080",
  })
})

test("parses user:pass@host:port and encodes credentials", () => {
  assert.deepEqual(parseProxyLine("alice:p@ss:word@1.2.3.4:3128"), {
    key: "1.2.3.4:3128",
    url: "http://alice:p%40ss%3Aword@1.2.3.4:3128",
  })
})

test("parses schemes", () => {
  assert.deepEqual(parseProxyLine("socks5://alice:pass@host.example:1080"), {
    key: "host.example:1080",
    url: "socks5://alice:pass@host.example:1080",
  })
  assert.deepEqual(parseProxyLine("socks5h://host.example:1080"), {
    key: "host.example:1080",
    url: "socks5h://host.example:1080",
  })
  assert.equal(parseProxyLine("ftp://host:21"), null)
})

test("parses bracketed IPv6", () => {
  assert.deepEqual(parseProxyLine("http://alice:pass@[2001:db8::1]:8080"), {
    key: "[2001:db8::1]:8080",
    url: "http://alice:pass@[2001:db8::1]:8080",
  })
  assert.deepEqual(parseProxyLine("[2001:db8::2]:9090"), {
    key: "[2001:db8::2]:9090",
    url: "http://[2001:db8::2]:9090",
  })
})

test("rejects comments, malformed hosts and invalid ports", () => {
  assert.equal(parseProxyLine("# comment"), null)
  assert.equal(parseProxyLine(""), null)
  assert.equal(parseProxyLine("host"), null)
  assert.equal(parseProxyLine("host:0"), null)
  assert.equal(parseProxyLine("host:99999"), null)
  assert.equal(parseProxyLine("host:abc"), null)
  assert.equal(parseProxyLine("http://"), null)
})

test("keeps the host in the key lower-cased", () => {
  assert.equal(parseProxyLine("Proxy.Example.COM:8080").key, "proxy.example.com:8080")
})
