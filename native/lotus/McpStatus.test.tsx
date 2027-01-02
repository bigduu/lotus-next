import { expect, open, test, type App } from "nsh/test"

const path = "http://127.0.0.1:19351/api/v1/mcp/servers"
const date = "2026-12-20T12:00:00Z"
const local = { type: "stdio", command: "private-command", args: ["private-argument"] }
const remote = { type: "streamable_http", url: "https://private.invalid/path" }
function settings(servers: object[], locale = "zh-CN") {
  return open("./CatalogFixture.tsx", {
    width: 390, height: 800, platform: "macos",
    storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
    network: { [path]: { body: { servers } } },
  })
}
function readOnly(a: App) {
  expect(a.requests().map(r => r.method + " " + r.url)).toEqual(["GET " + path])
  expect(JSON.stringify([a.texts(), a.storage()]).includes("private")).toBe(false)
}
const entry = (id: string, enabled = true) => ({ id, enabled, config: { transport: local } })

for (const nested of [true, false]) {
  test((nested ? "nested" : "legacy") + " MCP history distinguishes idle, previously stopped and disabled", async () => {
    const server = (id: string, history = {}, enabled = true) => {
      const runtime = { status: "stopped", ...history }
      return { ...entry(id, enabled), ...(nested ? { runtime } : runtime) }
    }
    const a = await settings([
      server("quiet", { tool_count: 5, restart_count: 0, last_error: "" }),
      server("paused", { last_error: "private failure" }, false),
      server("connected", { connected_at: date }),
      server("disconnected", { disconnected_at: date }),
      server("ping", { last_ping_at: date }),
      server("restart", { restart_count: 2 }),
      server("failure", { last_error: "private failure" }),
    ])
    await a.waitFor("id:catalog-card-6")
    expect(a.count("text:标准输入输出 · 已启用 · 未连接")).toBe(1)
    expect(a.count("text:标准输入输出 · 已停止")).toBe(5)
    expect(a.count("text:标准输入输出 · 已关闭")).toBe(1)
    await a.press("id:catalog-card-0")
    await a.waitFor("id:catalog-detail")
    await a.press("id:catalog-english")
    await a.waitFor("text:Standard I/O · Enabled · Not connected")
    expect(a.count("text:Standard I/O · Stopped")).toBe(5)
    expect(a.count("text:Standard I/O · Off")).toBe(1)
    expect(a.shows("text:Enabled")).toBe(true)
    expect(a.shows("text:Disabled")).toBe(true)
    expect(a.texts().some(text => text.includes("Last checked  None yet"))).toBe(true)
    readOnly(a)
  })
}

test("MCP settings display only recognized runtime states and the normalized transport", async () => {
  const a = await settings([
    { ...entry("ready"), status: "stopped", runtime: { status: " READY " } },
    { ...entry("degraded"), config: { transport: remote }, runtime: { status: "degraded" } },
    { ...entry("starting"), status: "connecting" },
    { ...entry("failed"), runtime: { status: "error", last_error: "private failure" } },
    { ...entry("future"), runtime: { status: "private status" } },
    { ...entry("spoof"), status: "idle" },
    { ...entry("malformed"), runtime: { status: { state: "ready" } } },
    { ...entry("mixed"), restart_count: 1, runtime: { status: "stopped" } },
    { ...entry("empty"), config: { transport: { ...remote, type: "streamablehttp" } } },
  ])
  await a.waitUntil(() => a.shows("id:catalog-card-8") || a.shows("id:catalog-error"))
  expect(a.count("text:标准输入输出 · 已连接")).toBe(1)
  expect(a.count("text:Streamable HTTP · 服务降级")).toBe(1)
  expect(a.count("text:标准输入输出 · 连接中")).toBe(1)
  expect(a.count("text:标准输入输出 · 连接失败")).toBe(1)
  expect(a.count("text:标准输入输出 · 状态未知")).toBe(3)
  expect(a.count("text:标准输入输出 · 已停止")).toBe(1)
  expect(a.count("text:Streamable HTTP · 已启用 · 未连接")).toBe(1)
  readOnly(a)
})

for (const [locale, label] of [
  ["zh-TW", "已啟用 · 未連線"], ["ja-JP", "有効 · 未接続"],
  ["fr-FR", "Activé · Non connecté"], ["hi-IN", "सक्षम · कनेक्ट नहीं है"],
]) test("an idle MCP connection uses the " + locale + " catalog at narrow width", async () => {
  const a = await settings([{ ...entry("quiet"), status: "stopped" }], locale)
  await a.waitFor("id:catalog-card-0")
  await a.waitUntil(() => a.texts().some(text => text.endsWith(" · " + label)))
  const box = a.layout("id:catalog-card-0")!
  expect(box.width > 0 && box.x >= 0 && box.x + box.width <= 390).toBe(true)
  readOnly(a)
})

for (const [name, invalid] of [
  ["transport", { config: { transport: { ...local, type: "private-unknown" } } }],
  ["arguments", { config: { transport: { ...local, args: [null] } } }],
  ["counts", { restart_count: -1 }],
  ["date", { last_ping_at: "private-invalid" }],
  ["runtime", { runtime: [] }],
] as const) test("invalid MCP " + name + " cannot expose a usable card", async () => {
  const a = await settings([{ ...entry("invalid"), status: "stopped", ...invalid }])
  await a.waitFor("id:catalog-error")
  expect(a.shows("id:catalog-card-0")).toBe(false)
  readOnly(a)
})
