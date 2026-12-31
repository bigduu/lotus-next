import { expect, open, test, type App, type OpenOptions } from "nsh/test"

type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
const base = "http://127.0.0.1:19351/api/v1/"
const list = base + "mcp/servers", apps = base + "plugins"
const app = (ids: unknown[], version = "1.0.0", status = "installed") => ({
  id: "notes", name: "Notes", version, status, source: { type: "npm", package: "test-notes" },
  registered: { mcp_server_ids: ids },
  service_status: [{ id: "indexer", state: "running", restart_count: 0 }],
})
const server = (id: string, enabled = true, command = "private-command") => ({
  id, name: "Notes server", enabled,
  config: { transport: { type: "stdio", command, args: ["private-argument"] } },
  runtime: { status: "stopped" },
})
async function openApp(network: Routes) {
  const a = await open("./CatalogFixture.tsx", {
    platform: "macos", width: 390, height: 820, network,
  })
  await a.waitFor("id:catalog-card-0")
  await a.press("id:tab-plugins")
  await a.waitFor("text:Notes")
  await a.press("id:catalog-card-0")
  await a.waitUntil(() => a.texts().some((t) => t.includes("indexer")))
  return a
}
const writes = (a: App) => a.requests().filter((r) => r.method !== "GET").map(r => r.method + " " + r.url)
const button = "id:plugin-connection-local"
const includes = (a: App, text: string) => a.texts().some(s => s.includes(text))

test("Apps resolve each exact server ID separately from service processes and refresh all labels in place", async () => {
  const a = await openApp({
    [list]: { body: { servers: [
      server("local"), server("off", false), server("unrelated"),
      { ...server("stopped"), runtime: { status: "stopped", last_error: "private-error" } },
    ] } },
    [apps]: { body: { plugins: [app(["local", "stopped", "off", "LOCAL"])] } },
  })
  expect(a.shows(button)).toBe(true)
  expect(a.shows("id:plugin-connection-unrelated")).toBe(false)
  expect(a.shows("id:plugin-connection-LOCAL")).toBe(false)
  expect(includes(a, "已启用 · 未连接")).toBe(true)
  await a.press("id:catalog-english")
  await a.waitUntil(() => includes(a, "Enabled · Not connected"))
  for (const text of ["Off", "Stopped", "LOCAL", "Unconfirmed", "indexer"]) expect(includes(a, text)).toBe(true)
  expect(JSON.stringify([a.texts(), a.storage()]).includes("private")).toBe(false)
  expect(writes(a)).toEqual([])
})

for (const kind of ["denied", "duplicate", "malformed", "installing", "bad registration", "unknown", "untyped ids"]) {
  test("preserve app details without offering changes for " + kind, async () => {
    let reads = 0
    const s = server("local")
    const a = await openApp({
      [list]: () => {
        if (reads++ === 0) return { body: { servers: [s] } }
        if (kind === "denied") return { status: 403, body: { error: "private" } }
        if (kind === "duplicate") return { body: { servers: [s, s] } }
        if (kind === "malformed") return { body: { servers: [{ ...s, enabled: 1 }] } }
        if (kind === "unknown") return { body: { servers: [{ ...s, runtime: { status: "future" } }] } }
        return { body: { servers: [s] } }
      },
      [apps]: { body: { plugins: [
        kind === "untyped ids" ? { ...app([]), registered: { mcp_server_ids: 2 } } :
        app(kind === "bad registration" ? ["local", "local"] : ["local"], "1.0.0", kind === "installing" ? kind : "installed"),
      ] } },
    })
    expect(a.shows(button)).toBe(false)
    expect(includes(a, "private")).toBe(false)
    expect(writes(a)).toEqual([])
  })
}

for (const mode of ["connect", "disconnect", "launch", "policy", "owner", "mapping", "missing", "wrong receipt", "unchanged", "late replacement"]) {
  test("Apps check the server, its registration and its receipt for " + mode, async () => {
    let reviewing = false, sent = false
    const initial = mode === "disconnect", path = list + "/local/" + (initial ? "disconnect" : "connect")
    const a = await openApp({
      [list]: () => {
        const changed = (mode === "launch" && reviewing) || (mode === "late replacement" && sent)
        const row = server("local", sent && mode !== "unchanged" ? !initial : initial, changed ? "replacement" : undefined)
        const config = mode === "policy" && reviewing ? { ...row.config, allowed_tools: ["changed"] } : row.config
        return { body: { servers: reviewing && mode === "missing" ? [] : [{ ...row, config }] } }
      },
      [apps]: () => ({ body: { plugins: [app(
        [reviewing && mode === "mapping" ? "other" : "local"], reviewing && mode === "owner" ? "2.0.0" : undefined,
      )] } }),
      ["POST " + path]: () => {
        sent = true
        return { body: { server_id: mode === "wrong receipt" ? "other" : "local" } }
      },
    })
    await a.press(button)
    await a.waitFor("id:confirm")
    expect(includes(a, "local")).toBe(true)
    expect(writes(a)).toEqual([])
    reviewing = true
    await a.press("id:confirm")
    const success = mode === "connect" || mode === "disconnect"
    await a.waitFor(success ? "text:已保存并核对设置" : "id:catalog-error")
    expect(writes(a)).toEqual(["launch", "policy", "owner", "mapping", "missing"].includes(mode) ? [] : ["POST " + path])
    expect(includes(a, "private")).toBe(false)
  })
}

test("cancel and an origin change during verification cannot apply an earlier app switch", async () => {
  let reviewing = false
  const a = await openApp({
    [list]: () => ({ body: { servers: [server("local")] }, delay: reviewing ? 1200 : 0 }),
    [apps]: { body: { plugins: [app(["local"])] } },
    [apps.replace("19351", "19352")]: { body: { plugins: [{ ...app([]), name: "Other" }] } },
  })
  await a.press(button)
  await a.waitFor("id:cancel")
  await a.press("id:cancel")
  expect(writes(a)).toEqual([])
  reviewing = true
  await a.press(button)
  await a.waitFor("id:confirm")
  await a.press("id:confirm")
  await a.waitUntil(() => a.requests().filter(r => r.url === list).length === 3)
  await a.press("id:switch-host")
  await a.waitFor("text:Other")
  await a.wait(1400)
  expect(writes(a)).toEqual([])
  expect(a.shows("id:catalog-error")).toBe(false)
  expect(includes(a, "Notes")).toBe(false)
})

test("servers claimed by two different apps keep both apps read-only for that ID", async () => {
  const a = await openApp({
    [list]: { body: { servers: [server("local"), server("other")] } },
    [apps]: { body: { plugins: [app(["local", "other"]), { ...app(["local"]), id: "sibling", name: "Sibling" }] } },
  })
  expect(a.shows(button)).toBe(false)
  expect(a.shows("id:plugin-connection-other")).toBe(true)
  expect(writes(a)).toEqual([])
})

for (const phase of ["before", "after", "reordered"]) {
  test("app source identity is private and stable across a switch · " + phase, async () => {
    let reviewing = false, sent = false
    const path = list + "/local/connect"
    const a = await openApp({
      [list]: () => ({ body: { servers: [server("local", sent)] } }),
      [apps]: () => {
        const local = { type: "local_dir", path: "/private/original" }
        const archive = { type: "url", url: "https://private.invalid/pkg", sha256: "a".repeat(64) }
        const source = phase === "after"
          ? { ...archive, sha256: sent ? "b".repeat(64) : archive.sha256 }
          : reviewing ? { path: phase === "before" ? "/private/other" : local.path, type: local.type } : local
        return { body: { plugins: [{ ...app(["local"]), source }] } }
      },
      ["POST " + path]: () => {
        sent = true
        return { body: { server_id: "local" } }
      },
    })
    await a.press(button)
    await a.waitFor("id:confirm")
    expect(JSON.stringify([a.texts(), a.storage()]).includes("private")).toBe(false)
    reviewing = true
    await a.press("id:confirm")
    await a.waitFor(phase === "reordered" ? "text:已保存并核对设置" : "id:catalog-error")
    expect(writes(a)).toEqual(phase === "before" ? [] : ["POST " + path])
    expect(JSON.stringify([a.texts(), a.storage()]).includes("private")).toBe(false)
  })
}
