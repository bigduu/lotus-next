import { expect, open, test, type App, type OpenOptions } from "nsh/test"

const api = "http://127.0.0.1:19351/api/v1/"
const servers = api + "mcp/servers"
const bootstrap = api + "bootstrap"
const put = "PUT " + servers + "/local"
const ack = { body: { server_id: "local" } }
const owner = {
  schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo", version: "2026.12.41" },
  auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
}
const transport = { type: "stdio", command: "fixture", args: ["private-args"], env: { KEY: true } }
const settings = {
  transport, allowed_tools: ["read", "write"], denied_tools: [], task_tools: ["edit", "list"],
  request_timeout_ms: 60000, healthcheck_interval_ms: 30000,
}
const updated = { ...settings, denied_tools: ["remove"] }
const item = (config: object = settings) => ({
  id: "local", name: "Documents", enabled: false, config,
  runtime: { status: "stopped", tool_count: 0, restart_count: 0 },
})
const inventory = (config?: object) => ({ body: { servers: [item(config)] } })
const saved = "已保存并核对设置"
const mismatch = "列表与提交的配置不一致"
const unreadable = "无法读取应用列表"
const uncertain = "无法确认是否已保存"
const has = (a: App, value: string) => a.texts().join("").includes(value)
const writes = (a: App) => a.requests().filter(r => r.method !== "GET")
const refresh = async (a: App) => {
  await a.press("id:catalog-refresh")
  await a.waitUntil(() => a.enabled("id:catalog-refresh"))
}
type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
async function start(routes: Routes, reconnect = "") {
  const network = { [bootstrap]: { body: owner }, [servers]: inventory(), [put]: ack, ...routes }
  const a = await open("./CatalogFixture.tsx", {
    width: 920, height: 780, platform: "macos", network, host: { params: { reconnect } },
  })
  await a.waitFor("id:catalog-card-0")
  return a
}
async function edit(a: App, field = "deny", value = "remove") {
  await a.press("id:catalog-card-0")
  await a.press("id:catalog-action-edit")
  const target = "id:catalog-field-" + field
  await a.waitFor(target)
  if (field !== "deny") await a.clear(target)
  await a.type(target, value)
  await a.press("id:confirm")
  await a.press("id:confirm")
  await a.waitUntil(() => !a.shows("id:confirm") || a.shows("id:catalog-action-error"))
}

for (const field of ["deny", "timeout"]) {
  test("MCP receipt · unchanged " + field + " stays mismatched until a matching read, never another PUT", async () => {
    let current: object = settings
    const a = await start({ [servers]: () => inventory(current) })
    await edit(a, field, field === "deny" ? "remove" : "9000")
    expect(has(a, saved)).toBe(false)
    expect(has(a, mismatch)).toBe(true)
    await refresh(a)
    expect(has(a, mismatch)).toBe(true)
    current = field === "deny" ? updated : { ...settings, request_timeout_ms: 9000 }
    await refresh(a)
    expect(has(a, saved)).toBe(true)
    expect(has(a, mismatch)).toBe(false)
    expect(writes(a).length).toBe(1)
  })
}

for (const reply of [{ server_id: "local", error: "private-error" }, { server_id: "else" }, {}]) {
  test("MCP receipt · never confirm a failed or foreign acknowledgement · " + (reply.server_id ?? "missing"), async () => {
    let sent = false
    const a = await start({
      [put]: () => { sent = true; return { body: reply } },
      [servers]: () => inventory(sent ? updated : settings),
    })
    await edit(a)
    expect(has(a, saved)).toBe(false)
    expect(has(a, uncertain)).toBe(true)
    expect(has(a, "private-error")).toBe(false)
    await refresh(a)
    expect(has(a, saved)).toBe(false)
    expect(writes(a).length).toBe(1)
  })
}

test("MCP receipt · explicit precommit rejection retains the form and withholds diagnostics", async () => {
  const a = await start({
    [put]: { status: 500, body: { error: { code: "mcp_initialization_failed", message: "private-error" } } },
  })
  await edit(a)
  expect(has(a, "原配置已保留")).toBe(true)
  expect(has(a, "private-error")).toBe(false)
  await a.press("id:cancel")
  expect(a.value("id:catalog-field-deny")).toBe("remove")
  expect(writes(a).length).toBe(1)
})

test("MCP receipt · a delayed add only confirms after an available, matching registration", async () => {
  let created = false, available = false
  const added = {
    ...item({ transport: { type: "stdio", command: "fixture", args: [], env: { EXAMPLE: true } } }),
    id: "second", name: "Secondary",
  }
  const a = await start({
    ["POST " + servers]: () => { created = true; return { body: { server_id: "second" }, delay: 180 } },
    [servers]: () => !created ? inventory() : available ? { body: { servers: [item(), added] } } : { status: 503 },
  })
  await a.press("id:catalog-create")
  await a.waitFor("id:catalog-field-id")
  await a.type("id:catalog-field-id", "second")
  await a.type("id:catalog-field-name", "Secondary")
  await a.type("id:catalog-field-command", "fixture")
  await a.type("id:catalog-field-keys", '{"EXAMPLE":"private-value"}')
  await a.press("id:confirm")
  await a.press("id:confirm")
  await a.waitUntil(() => !a.shows("id:confirm"))
  expect(has(a, saved)).toBe(false)
  expect(has(a, unreadable)).toBe(true)
  expect(has(a, "private-value")).toBe(false)
  await refresh(a)
  expect(has(a, unreadable)).toBe(true)
  available = true
  await refresh(a)
  expect(has(a, saved)).toBe(true)
  expect(has(a, "Secondary")).toBe(true)
  expect(writes(a).length).toBe(1)
})

test("MCP receipt · only the complete public registration resolves a pending edit", async () => {
  let current: object = inventory().body
  const a = await start({ [servers]: () => ({ body: current }) })
  await edit(a)
  for (const row of [
    undefined,
    { ...item(updated), id: "different" },
    { ...item(updated), name: "Other" },
    { ...item(updated), enabled: true },
    item({ ...updated, name: "Other" }),
    item({ ...updated, allowed_tools: ["read"] }),
    item({ ...updated, task_tools: undefined }),
    item({ ...updated, reconnect: { enabled: false } }),
    item({ ...updated, healthcheck_interval_ms: 1000 }),
    item({ ...updated, transport: { ...transport, startup_timeout_ms: 1 } }),
    item({ ...updated, transport: { ...transport, args: [] } }),
    item({ ...updated, transport: { ...transport, env: {} } }),
  ]) {
    current = { servers: row ? [row] : [] }
    await refresh(a)
    expect(has(a, saved)).toBe(false)
    expect(has(a, mismatch)).toBe(true)
  }
  current = inventory({ ...updated, task_tools: "invalid" }).body
  await refresh(a)
  expect(has(a, unreadable)).toBe(true)
  current = inventory({
    ...updated, allowed_tools: ["write", "read"], task_tools: ["list", "edit"],
    reconnect: { initial_backoff_ms: 1000, max_backoff_ms: 30000, enabled: true, max_attempts: 0 },
  }).body
  await refresh(a)
  expect(has(a, saved)).toBe(true)
  expect(has(a, "private-args")).toBe(false)
  expect(writes(a).length).toBe(1)
})

test("MCP receipt · HTTP rechecks header names and timeouts, never header values", async () => {
  const http = (name: string, connect_timeout_ms = 10000, configured: boolean | null = true) => inventory({
    ...settings, transport: { type: "streamable_http", url: "https://example.invalid/tools",
      connect_timeout_ms, headers: [{ name, configured: configured ?? undefined }] },
  })
  let current = http("KEY")
  const a = await start({ [servers]: () => current })
  await edit(a, "keys", '{"KEY":null,"NEW":"private-value"}')
  expect(has(a, mismatch)).toBe(true)
  current = http("NEW", 800)
  await refresh(a)
  expect(has(a, mismatch)).toBe(true)
  current = http("NEW", 10000, false)
  await refresh(a)
  expect(has(a, mismatch)).toBe(true)
  current = http("NEW", 10000, null)
  await refresh(a)
  expect(has(a, mismatch)).toBe(true)
  current = http("NEW")
  await refresh(a)
  expect(has(a, saved)).toBe(true)
  expect(has(a, "private-value")).toBe(false)
  expect(JSON.stringify(a.storage()).includes("private-value")).toBe(false)
  expect(writes(a).length).toBe(1)
  expect(JSON.parse(writes(a)[0].body!).config.transport.headers).toEqual([{ name: "NEW" }])
})

test("MCP receipt · unconfigured environment entries cannot confirm a replacement", async () => {
  let current = inventory()
  const a = await start({ [servers]: () => current })
  await edit(a)
  current = inventory({ ...updated, transport: { ...transport, env: { KEY: false } } })
  await refresh(a)
  expect(has(a, saved)).toBe(false)
  expect(has(a, unreadable)).toBe(true)
  current = inventory({ ...updated, transport: { ...transport, env: { KEY: "" } } })
  await refresh(a)
  expect(has(a, mismatch)).toBe(true)
  current = inventory(updated)
  await refresh(a)
  expect(has(a, saved)).toBe(true)
  expect(writes(a).length).toBe(1)
})

test("MCP receipt · an unavailable owner check after acknowledgement only postpones the inventory read", async () => {
  let blocked = false, sent = false, reads = 0
  const a = await start({
    [bootstrap]: () => blocked ? { status: 503 } : { body: owner },
    [put]: () => { sent = true; blocked = true; return ack },
    [servers]: () => { if (sent) ++reads; return inventory(sent ? updated : settings) },
  })
  await edit(a)
  expect(has(a, unreadable)).toBe(true)
  expect(has(a, saved)).toBe(false)
  expect(reads).toBe(0)
  blocked = false
  await refresh(a)
  expect(reads).toBe(1)
  expect(has(a, saved)).toBe(true)
  expect(writes(a).length).toBe(1)
})

for (const changed of [false, true]) {
  test("MCP receipt · masked registration names remain private and exact · changed=" + changed, async () => {
    const name = "Password Helper"
    let reads = 0, sent = false
    const a = await start({
      [servers]: () => ({ body: { servers: [{
        ...item({ ...(sent ? updated : settings), name }), name: ++reads > 1 && changed ? "Password Other" : name,
      }] } }),
      [put]: () => { sent = true; return ack },
    })
    expect(has(a, name)).toBe(false)
    await edit(a)
    expect(writes(a).length).toBe(changed ? 0 : 1)
    expect(has(a, saved)).toBe(!changed)
    expect(has(a, name)).toBe(false)
    expect(has(a, "Password Other")).toBe(false)
  })
}

test("MCP receipt · an explicit removal retires the receipt before an id can be reused", async () => {
  let current: object = inventory().body
  const a = await start({
    [servers]: () => ({ body: current }),
    ["DELETE " + servers + "/local"]: () => { current = { servers: [] }; return ack },
  })
  await edit(a)
  expect(has(a, mismatch)).toBe(true)
  await a.press("id:catalog-card-0")
  await a.press("id:catalog-action-remove")
  await a.press("id:confirm")
  await a.waitFor("id:catalog-empty")
  expect(a.shows("id:mcp-receipt")).toBe(false)
  current = inventory(updated).body
  await refresh(a)
  expect(has(a, saved)).toBe(false)
  expect(writes(a).map(r => r.method)).toEqual(["PUT", "DELETE"])
})

test("MCP receipt · an older acknowledgement cannot resolve a newer uncertain edit", async () => {
  let calls = 0, revised = false
  const a = await start({
    [put]: () => ++calls === 1 ? ack : { error: "lost" },
    [servers]: () => inventory(revised ? updated : settings),
  })
  await edit(a)
  expect(has(a, mismatch)).toBe(true)
  await edit(a, "timeout", "5000")
  expect(has(a, uncertain)).toBe(true)
  revised = true
  await refresh(a)
  expect(has(a, saved)).toBe(false)
  expect(a.shows("id:mcp-receipt")).toBe(false)
  expect(writes(a).length).toBe(2)
})

test("MCP receipt · a denied recheck before another edit retires all stale receipts", async () => {
  let revoked = false
  const a = await start({ [bootstrap]: () => revoked ? { status: 403 } : { body: owner } })
  await edit(a)
  expect(has(a, mismatch)).toBe(true)
  revoked = true
  await edit(a, "timeout", "5000")
  expect(a.shows("id:mcp-receipt")).toBe(false)
  expect(a.shows("id:catalog-card-0")).toBe(false)
  expect(writes(a).length).toBe(1)
})

for (const change of ["registration", "host", "account", "owner"]) {
  test("MCP receipt · discard the editor before writing on changed " + change, async () => {
    let reads = 0
    const a = await start({
      [servers]: () => ++reads === 1 || change !== "registration" ? inventory() :
        inventory({ ...settings, transport: { ...transport, command: "replacement" } }),
      [bootstrap]: () => change === "owner" && reads > 1 ? { status: 403 } : { body: owner },
      [servers.replace("19351", "19352")]: { body: { servers: [] } },
    }, "manual")
    if (change === "host") await a.press("id:queue-host")
    if (change === "account") {
      await a.press("id:catalog-card-0")
      await a.press("id:catalog-action-edit")
      await a.type("id:catalog-field-deny", "remove")
      await a.press("id:confirm")
      await a.keyboard.press("mod+j")
      await a.waitUntil(() => has(a, "replaced"))
      expect(a.shows("id:catalog-card-0")).toBe(false)
    } else await edit(a)
    await a.waitFor(change === "host" ? "id:catalog-empty" : "id:catalog-error")
    expect(a.shows("id:confirm")).toBe(false)
    expect(a.shows("id:catalog-action-edit")).toBe(false)
    expect(writes(a).length).toBe(0)
  })
}

test("MCP receipt · a login change retires unresolved edits without reading them as the new account", async () => {
  const a = await start({}, "manual")
  await edit(a)
  expect(has(a, mismatch)).toBe(true)
  const count = () => a.requests().filter(r => r.url === servers).length
  const before = count()
  await a.press("id:catalog-reconnect")
  await a.waitFor("text:replaced")
  expect(a.shows("id:mcp-receipt")).toBe(false)
  expect(a.shows("id:catalog-card-0")).toBe(false)
  expect(count()).toBe(before)
  await refresh(a)
  await a.waitFor("id:catalog-card-0")
  expect(count()).toBe(before + 1)
  expect(a.shows("id:mcp-receipt") || has(a, saved)).toBe(false)
  expect(writes(a).length).toBe(1)
})

for (const status of [403, 503]) {
  test("MCP receipt · replacing a login requires explicit owner admission before a fresh list · " + status, async () => {
    let denied = false, reads = 0
    const a = await start({
      [bootstrap]: () => denied ? { status } : { body: owner },
      [servers]: () => { reads++; return inventory() },
    }, "manual")
    await a.press("id:catalog-reconnect")
    await a.waitFor("text:replaced")
    expect(a.shows("id:catalog-error")).toBe(true)
    denied = true
    await refresh(a)
    expect(a.shows("id:catalog-card-0")).toBe(false)
    expect(reads).toBe(1)
    denied = false
    await refresh(a)
    await a.waitFor("id:catalog-card-0")
    expect(reads).toBe(2)
    expect(writes(a).length).toBe(0)
  })
}

for (const change of ["after PUT", "after read", "version"]) {
  test("MCP receipt · a late reply cannot confirm an edit after the owner changes · " + change, async () => {
    let sent = false, checked = false, allow = true
    const a = await start({
      [put]: () => { sent = true; return { ...ack, delay: 160 } },
      [servers]: () => {
        if (!sent) return inventory()
        checked = true
        return { ...inventory(updated), delay: 120 }
      },
      [bootstrap]: () => {
        if (!allow || !(change === "after PUT" ? sent : checked)) return { body: owner }
        return change === "version" ? { body: { ...owner, server: { ...owner.server, version: "2026.12.42" } } } :
          { status: 403 }
      },
    })
    await edit(a)
    expect(checked).toBe(change !== "after PUT")
    expect(has(a, saved)).toBe(false)
    expect(a.shows("id:catalog-card-0")).toBe(false)
    expect(a.shows("id:mcp-receipt")).toBe(false)
    allow = false
    await refresh(a)
    expect(a.shows("id:catalog-card-0")).toBe(true)
    expect(has(a, saved)).toBe(false)
    expect(writes(a).length).toBe(1)
  })
}

for (const change of ["account", "host"]) {
  test("MCP receipt · late matching readback cannot cross a changed " + change, async () => {
    let match = false, finalRead = false
    const a = await start({
      [servers]: () => {
        if (!match) return inventory()
        finalRead = true
        return { ...inventory(updated), delay: 900 }
      },
      [servers.replace("19351", "19352")]: { body: { servers: [] } },
    }, "manual")
    await edit(a)
    expect(has(a, mismatch)).toBe(true)
    match = true
    await a.press("id:catalog-refresh")
    await a.waitUntil(() => finalRead)
    if (change === "account") {
      await a.press("id:catalog-reconnect")
      await a.waitUntil(() => has(a, "replaced"))
      await a.waitFor("id:catalog-error")
    } else {
      await a.press("id:switch-host")
      await a.waitFor("id:catalog-empty")
      await a.wait(960)
    }
    expect(has(a, saved)).toBe(false)
    expect(a.shows("id:mcp-receipt")).toBe(false)
    expect(a.shows("id:catalog-card-0")).toBe(false)
    expect(writes(a).length).toBe(1)
  })
}
