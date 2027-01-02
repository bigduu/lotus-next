import { pinnedVersion, versionPattern } from "./CatalogPlugins"
import { expect, open, test, type OpenOptions } from "nsh/test"

const api = "http://127.0.0.1:19351/api/v1/"
const mcp = api + "mcp/servers"
const policyPath = api + "bamboo/permission/default-session-mode"
const skillPath = api + "skills?include_disabled=true&include_management=true&refresh=true"
const masking = api + "bamboo/keyword-masking"
type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
const server = (enabled: boolean) => ({
  id: "local",
  name: "Documents",
  enabled,
  config: {
    transport: { type: "stdio", command: "private-command", args: ["api_secret"], env: { KEY: "no-display" } },
  },
  runtime: { status: enabled ? "ready" : "stopped", tool_count: 3, restart_count: 0, last_error: "sensitive failure" },
})
const prompt = { id: "general_assistant", is_default: true, name: "助手", content: "hidden contents" }
const rules = [{ match_type: "exact", enabled: true, pattern: "never-render" }]
const task = (enabled: boolean) => ({
  id: "sync",
  enabled,
  name: "团队同步",
  updated_at: "2026-12-19T01:00:00Z",
  trigger: { type: "daily", hour: 8, minute: 30 },
  state: { total_run_count: 3, total_failure_count: 1, total_success_count: 2 },
})
function routes(): Routes {
  return {
    [mcp]: { body: { servers: [server(false)] } },
    [api + "plugins"]: {
      body: {
        plugins: [
          {
            id: "jiandu",
            name: "Jiandu",
            version: "1.1.0",
            status: "installed",
            source: { type: "npm", url: "hidden url" },
            registered: { mcp_server_ids: ["jiandu"] },
          },
        ],
      },
    },
    [skillPath]: { body: { skills: [{ id: "writer", name: "写作", description: "撰写文本" }] } },
    [api + "bootstrap"]: { body: {
      schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
      auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
    } },
    [api + "bamboo/config/sections/tools-skills"]: { status: 404 },
    [api + "bamboo/config"]: { body: { skills: { disabled: [] } } },
    [api + "prompt-presets"]: { body: { prompts: [prompt] } },
    [api + "schedules"]: { body: { schedules: [task(true)] } },
    [api + "metrics/memory/summary"]: {
      body: {
        total_memories: 2,
        project_count: 1,
        by_type: { user: 2 },
        by_status: { active: 2 },
        by_scope: { project: 1, global: 1 },
      },
    },
    [policyPath]: { body: { mode: "default", revision: 8, supervisor_approval_handoff_enabled: false } },
    [api + "bamboo/permission/ask-rules"]: { body: { rules: ["Bash(very private)"] } },
    [masking]: { body: { entries: rules } },
  }
}
async function start(network: Routes = routes(), width = 920, reconnect = "") {
  const app = await open("./CatalogFixture.tsx", {
    width, height: 780, platform: "macos", network, host: { params: { reconnect } },
  })
  await app.waitFor("text:Documents")
  return app
}
test("catalog reads all eight inventories without rendering credential-bearing fields", async () => {
  const app = await start()
  await app.press("id:catalog-card-0")
  await app.waitFor("id:catalog-detail")
  for (const value of ["private-command", "api_secret", "no-display", "sensitive failure"])
    expect(app.shows("text:" + value)).toBe(false)
  for (const [tab, text] of [
    ["plugins", "Jiandu"],
    ["skills", "写作"],
    ["prompts", "助手"],
    ["schedules", "团队同步"],
    ["jiandu", "全局记忆"],
    ["permissions", "按需确认"],
    ["masking", "规则 1"],
  ]) {
    await app.press("id:tab-" + tab)
    await app.waitFor("text:" + text)
    await app.press("id:catalog-card-0")
    await app.waitFor("id:catalog-detail")
    for (const value of ["hidden contents", "hidden url", "very private", "never-render"])
      expect(app.shows("text:" + value)).toBe(false)
  }
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
})
test("catalog narrows rows and drops the first host's page on a failed switch", async () => {
  const network = routes()
  const second = "http://127.0.0.1:19352/api/v1/mcp/servers"
  let reads = 0
  network[second] = () =>
    ++reads === 1 ? { status: 403, body: { error: "detail-not-for-display" } } : { body: { servers: [] } }
  const app = await start(network, 420)
  await app.type("id:catalog-search", "missing")
  await app.waitFor("text:没有匹配项")
  await app.press("id:catalog-reset")
  await app.waitFor("text:Documents")
  await app.press("id:switch-host")
  await app.waitFor("id:catalog-error")
  expect(app.shows("text:Documents")).toBe(false)
  expect(app.shows("text:detail-not-for-display")).toBe(false)
  await app.press("id:catalog-refresh")
  await app.waitFor("id:catalog-empty")
})
test("MCP connect and schedule pause write one scoped change, then verify inventory", async () => {
  const network = routes()
  let enabled = false,
    scheduled = true
  network[mcp] = () => ({ body: { servers: [server(enabled)] } })
  network["POST " + mcp + "/local/connect"] = () => {
    enabled = true
    return { body: { server_id: "local" } }
  }
  network[api + "schedules"] = () => ({ body: { schedules: [task(scheduled)] } })
  network["PATCH " + api + "schedules/sync"] = (request) => {
    expect(JSON.parse(request.body!)).toEqual({ enabled: false })
    scheduled = false
    return { body: task(false) }
  }
  const app = await start(network)
  for (const [tab, text, after] of [
    ["mcp", "Documents", "已启用"],
    ["schedules", "团队同步", "已暂停"],
  ]) {
    await app.press("id:tab-" + tab)
    await app.waitFor("text:" + text)
    await app.press("id:catalog-card-0")
    await app.press("id:catalog-toggle")
    await app.waitFor("id:confirm")
    await app.press("id:confirm")
    await app.waitFor("text:已保存并核对设置")
    await app.waitFor("text:" + after)
  }
  expect(app.requests().filter((r) => r.method !== "GET").length).toBe(2)
})
test("adding a prompt retains the draft on cancellation and checks the created preset after save", async () => {
  const network = routes()
  const created = { id: "custom", name: "Review", content: "Check changes", is_default: false }
  let saved = false
  network[api + "prompt-presets"] = () => ({ body: { prompts: saved ? [prompt, created] : [prompt] } })
  network["POST " + api + "prompt-presets"] = (request) => {
    expect(JSON.parse(request.body!)).toEqual({ name: created.name, content: created.content })
    saved = true
    return { body: { prompt: created } }
  }
  const app = await start(network)
  await app.press("id:tab-prompts")
  await app.waitFor("id:catalog-add")
  await app.press("id:catalog-add")
  await app.type("id:catalog-name", created.name)
  await app.type("id:catalog-content", created.content)
  await app.waitFor("text:待保存")
  await app.press("id:catalog-save")
  await app.press("id:cancel")
  await app.waitUntil(() => !app.shows("id:modal"))
  expect(app.value("id:catalog-content")).toBe(created.content)
  await app.press("id:catalog-save")
  await app.press("id:confirm")
  await app.waitFor("text:已保存并核对设置")
  await app.waitFor("text:Review")
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})
test("a conflicting permission revision is never replayed", async () => {
  const network = routes()
  network["PUT " + policyPath] = (request) => {
    expect(JSON.parse(request.body!)).toEqual({ mode: "auto", expected_revision: 8 })
    return { status: 409 }
  }
  const app = await start(network)
  await app.press("id:tab-permissions")
  await app.waitFor("id:catalog-mode")
  await app.press("id:catalog-mode")
  await app.waitFor("text:不再询问")
  await app.press("text:不再询问")
  await app.waitFor("id:confirm")
  expect(app.requests().some((r) => r.method === "PUT")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("id:catalog-error")
  expect(app.shows("id:catalog-mode")).toBe(false)
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(1)
})

test("extra details are loaded on demand and stay with the chosen server or schedule", async () => {
  const network = routes()
  network[mcp + "/local/tools"] = {
    body: { tools: [{ server_id: "local", original_name: "read_file", description: "private" }] },
  }
  network[api + "schedules/sync/runs"] = { body: { schedule_id: "other", runs: [] } }
  network[api + "plugins/official/jiandu/release"] = { body: { id: "jiandu", version: "1.3.0" } }
  const app = await start(network)
  for (const [tab, expected] of [
    ["mcp", "read_file"],
    ["plugins", "官方版本  1.3.0"],
    ["schedules", "读取失败，请重试。"],
  ]) {
    await app.press("id:tab-" + tab)
    await app.waitFor("id:catalog-card-0")
    await app.press("id:catalog-card-0")
    await app.waitFor("id:catalog-inspect")
    await app.press("id:catalog-inspect")
    await app.waitFor("text:" + expected)
  }
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
})

test("changing a skill preserves unrelated IDs and model limits while leaving credentials out of the patch", async () => {
  const network = routes()
  const config = api + "bamboo/config",
    model_limits = { example: 4000 }
  let disabled = ["other"]
  network[config] = () => ({ body: { skills: { disabled }, model_limits, proxy_auth: "secret" } })
  network["POST " + config] = (request) => {
    disabled = ["other", "writer"]
    expect(JSON.parse(request.body!)).toEqual({ skills: { disabled }, model_limits })
    return { body: { skills: { disabled } } }
  }
  const app = await start(network)
  await app.press("id:tab-skills")
  await app.waitFor("text:写作")
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-toggle")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:已保存并核对设置")
  await app.waitFor("text:已停用")
})

test("approval rule changes use a matched policy revision and notify the parent after verification", async () => {
  const network = routes(),
    path = api + "bamboo/permission/ask-rules"
  let revision = 2,
    rules = ["Read(*)"]
  network[policyPath] = () => ({ body: { mode: "default", revision } })
  network[path] = () => ({ body: { rules, revision } })
  network["PUT " + path] = (request) => {
    rules = ["Read(*)", "Edit(*)"]
    expect(JSON.parse(request.body!)).toEqual({ rules, expected_revision: revision })
    revision++
    return { body: { rules, revision } }
  }
  const app = await start(network)
  await app.press("id:tab-permissions")
  await app.waitFor("id:catalog-add")
  await app.press("id:catalog-add")
  await app.type("id:catalog-rule", "Edit(*)")
  await app.press("id:catalog-save")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:策略更新 1")
  await app.waitFor("text:Edit")
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(1)
})

test("masking validates before writing and refuses to replace concurrently changed rules", async () => {
  const network = routes()
  let changed = false
  network[masking] = () => ({ body: { entries: changed ? [] : rules } })
  network["POST " + masking + "/validate"] = () => {
    changed = true
    return { body: { valid: true } }
  }
  const app = await start(network)
  await app.press("id:tab-masking")
  await app.waitFor("id:catalog-add")
  await app.press("id:catalog-add")
  await app.type("id:catalog-pattern", "new-pattern")
  await app.press("id:catalog-save")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("id:catalog-error")
  expect(
    app
      .requests()
      .filter((r) => r.method === "POST")
      .map((r) => r.url),
  ).toEqual([masking + "/validate"])
})

test("rename changes only the selected custom prompt name", async () => {
  const network = routes(),
    path = api + "prompt-presets"
  let item = { ...prompt, id: "x", name: "Draft", is_default: false }
  network[path] = () => ({ body: { prompts: [item] } })
  network["PATCH " + path + "/x"] = (request) => {
    const body = JSON.parse(request.body!)
    expect(Object.keys(body)).toEqual(["name"])
    item = { ...item, name: body.name }
    return { body: { prompt: item } }
  }
  const app = await start(network)
  await app.press("id:tab-prompts")
  await app.waitFor("text:Draft")
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-rename")
  await app.waitFor("id:catalog-new-name")
  await app.clear("id:catalog-new-name")
  await app.type("id:catalog-new-name", "Password rotation")
  await app.press("id:confirm")
  await app.waitFor("text:已保存并核对设置")
  expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(1)
  expect(app.shows("text:内容已隐藏")).toBe(true)
  expect(app.texts().join("").includes("Password rotation")).toBe(false)
})

test("a changed MCP launch target blocks confirmation even when its display name is unchanged", async () => {
  const network = routes()
  let changed = false
  network[mcp] = () => {
    const row = server(false)
    if (changed) row.config.transport.command = "replacement"
    return { body: { servers: [row] } }
  }
  const app = await start(network)
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-toggle")
  await app.waitFor("id:confirm")
  changed = true
  await app.press("id:confirm")
  await app.waitFor("id:catalog-error")
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
})

test("catalog search, filtering and the expanded card fit a narrow pane", async () => {
  const network = routes()
  network[mcp] = { body: { servers: [server(false), { ...server(true), id: "second", name: "Photos" }] } }
  const app = await start(network, 420)
  const search = app.layout("id:catalog-search")!,
    filter = app.layout("id:catalog-filter")!
  expect(search.width > 50 && search.x >= 0 && search.x + search.width <= 420).toBe(true)
  expect(filter.y >= search.y + search.height && filter.x + filter.width <= 420).toBe(true)
  await app.press("id:catalog-filter")
  await app.keyboard.press("down")
  await app.keyboard.press("enter")
  await app.waitUntil(() => !app.shows("text:Photos"))
  await app.press("id:catalog-card-0")
  await app.waitFor("id:catalog-detail")
  const detail = app.layout("id:catalog-detail")!,
    button = app.layout("id:catalog-toggle")!
  expect(button.x >= detail.x && button.x + button.width <= detail.x + detail.width + 1).toBe(true)
})

test("two changed private titles do not authorize renaming a different revision", async () => {
  const network = routes(),
    path = api + "prompt-presets"
  let current = "Password A"
  network[path] = () => ({ body: { prompts: [{ ...prompt, id: "x", name: current, is_default: false }] } })
  const app = await start(network)
  await app.press("id:tab-prompts")
  await app.waitFor("text:内容已隐藏")
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-rename")
  await app.waitFor("id:catalog-new-name")
  await app.clear("id:catalog-new-name")
  await app.type("id:catalog-new-name", "Updated")
  current = "Password B"
  await app.press("id:confirm")
  await app.waitFor("id:catalog-error")
  expect(app.requests().some((r) => r.method === "PATCH")).toBe(false)
})

test("MCP add refuses a duplicate before Bamboo's upsert and creates only after confirmation", async () => {
  const network = routes()
  let created = false
  const next = {
    ...server(false),
    id: "second",
    name: "Secondary",
    config: { transport: { type: "stdio", command: "fixture", args: [], env: { EXAMPLE: true } } },
  }
  network[mcp] = () => ({ body: { servers: created ? [server(false), next] : [server(false)] } })
  network["POST " + mcp] = (r) => {
    const { config, credential_changes } = JSON.parse(r.body!)
    expect([config.id, config.enabled, config.transport.command, config.transport.env]).toEqual([
      "second",
      false,
      "fixture",
      {},
    ])
    expect(credential_changes).toEqual({ headers: {}, env: { EXAMPLE: { action: "replace", value: "mock-value" } } })
    created = true
    return { body: { server_id: "second" } }
  }
  const app = await start(network)
  await app.press("id:catalog-create")
  await app.waitFor("id:catalog-field-id")
  await app.type("id:catalog-field-id", "local")
  await app.type("id:catalog-field-command", "fixture")
  await app.type("id:catalog-field-name", "Secondary")
  await app.type("id:catalog-field-keys", '{"EXAMPLE":"mock-value"}')
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("id:catalog-action-error")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  await app.press("id:cancel")
  await app.clear("id:catalog-field-id")
  await app.type("id:catalog-field-id", "second")
  await app.press("id:confirm")
  expect(app.texts().join("").includes("mock-value")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:Secondary")
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})

test("MCP retained credentials cannot follow a different executable", async () => {
  const app = await start()
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-action-edit")
  await app.waitFor("id:catalog-field-command")
  await app.type("id:catalog-field-command", "-other")
  await app.press("id:confirm")
  await app.waitFor("id:catalog-action-error")
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
})

test("manual plugin versions allow exact prereleases but keep official releases stable", () => {
  for (const version of ["1.2.3", "0.0.1-alpha.0", "1.0.0+build.01", "2.0.0-rc.1+build.01"]) {
    expect(pinnedVersion(version)).toBe(true)
  }
  expect(versionPattern.test("2.0.0-rc.1")).toBe(false)
  for (const version of [
    "latest",
    "^1.2.3",
    "1.2",
    "01.2.3",
    "1.2.3-01",
    "1.2.3-a..b",
    "1.2.3+",
    "1.2.3+v+2",
    "1.2.3/evil",
    "1.2.3\n",
  ]) {
    expect(pinnedVersion(version)).toBe(false)
  }
})

test("manual plugin install uses a pinned source once and verifies uninstall", async () => {
  const network = routes()
  const plugin = {
    id: "demo",
    version: "1.2.3-rc.1+build.1",
    status: "installed",
    source: { type: "npm", package: "example-plugin", version: "1.2.3-rc.1+build.1" },
  }
  let present = false
  network[api + "plugins"] = () => ({ body: { plugins: present ? [plugin] : [] } })
  network["POST " + api + "plugins/install"] = (r) => {
    expect(JSON.parse(r.body!)).toEqual({ source: plugin.source })
    present = true
    return { body: plugin }
  }
  network["DELETE " + api + "plugins/demo"] = () => {
    present = false
    return { body: { id: "demo", removed: true } }
  }
  const app = await start(network)
  await app.press("id:tab-plugins")
  await app.waitFor("id:catalog-empty")
  await app.press("id:catalog-create")
  await app.type("id:catalog-field-package", "example-plugin")
  await app.type("id:catalog-field-version", "1.2.3-rc.1+build.1")
  await app.press("id:confirm")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:demo")
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-action-remove")
  await app.press("id:confirm")
  await app.waitFor("id:catalog-empty")
  expect(app.requests().filter((r) => r.method === "POST" || r.method === "DELETE").length).toBe(2)
})

test("Nova uses the same package for new installs and verified legacy updates", async () => {
  for (const update of [false, true]) {
    const network = routes()
    const source = { type: "npm", package: "@bigduu/nova", version: "0.3.8" }
    const legacy = { type: "npm", package: "@bigduu/nova-plugin", version: "0.3.7" }
    const record = (s: typeof source) => ({ id: "nova", version: s.version, status: "installed", source: s })
    let installed = update ? legacy : null
    network[api + "plugins"] = () => ({ body: { plugins: installed ? [record(installed)] : [] } })
    network[api + "plugins/official/nova/release"] = { body: { id: "nova", version: source.version } }
    network[api + "plugins/nova/app"] = () => ({
      body: {
        plugin_id: "nova",
        host: { os: "linux", arch: "x86_64", supported: false, reason: "unsupported_host" },
        connector: { state: installed ? "verified" : "missing", version: installed?.version ?? null, reason: null },
        capability: { supported: false, reason: "unsupported_host" },
        install: { available: false, reason: "unsupported_host" },
        app: null,
        artifact: null,
        desktop_server_id: null,
        desktop_readiness: "not_tested",
        manual_guidance: "Check on the host",
      },
    })
    network["POST " + api + (update ? "plugins/nova/update" : "plugins/install")] = (r) => {
      expect(JSON.parse(r.body!)).toEqual({ source })
      installed = source
      return { body: record(source) }
    }
    const app = await start(network)
    if (update) await app.press("id:catalog-english")
    await app.press("id:tab-plugins")
    if (update) {
      await app.waitFor("id:catalog-card-0")
      await app.press("id:catalog-card-0")
    }
    await app.waitFor("id:catalog-setup-nova")
    await app.press("id:catalog-setup-nova")
    const action = update ? "id:catalog-nova-update" : "id:catalog-nova-install"
    await app.waitFor(action)
    await app.waitFor(update ? "text:Update Nova" : "text:安装 Nova")
    if (update) await app.waitFor("text:Nova verified")
    await app.press(action)
    await app.waitFor("id:confirm")
    expect(app.texts().join().includes(update ? "update Nova using the official @bigduu/nova@0.3.8" : "安装官方软件包 @bigduu/nova@0.3.8")).toBe(true)
    await app.press("id:confirm")
    await app.waitFor(update ? "text:Nova updated and verified." : "text:Nova 已安装并通过检查。")
    expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
  }
})

test("Jiandu refuses a publisher change between review and confirmation", async () => {
  const network = routes()
  let reads = 0
  network[api + "plugins/jiandu/setup"] = () => ({
    body: {
      plugin_id: "jiandu",
      host: { os: "macos", arch: "arm64", libc: null, supported: true, reason: null },
      release: { version: "1.2.3", manifest_url: "https://example.test/mock", sha256: "2".repeat(64) },
      installed: { state: "missing", version: null, reason: null },
      install: { available: false, reason: "untrusted" },
      trust: { trusted: false, reason: "publisher_not_trusted" },
      external_client: null,
      trust_action: {
        available: true,
        reason: null,
        expected_revision: 1,
        publisher: { algorithm: "ed25519", label: "Fixture", public_key: (++reads === 1 ? "b" : "c").repeat(64) },
      },
    },
  })
  const app = await start(network)
  await app.press("id:tab-jiandu")
  await app.waitFor("id:catalog-setup-jiandu")
  await app.press("id:catalog-setup-jiandu")
  await app.waitFor("id:catalog-jiandu-trust")
  await app.press("id:catalog-jiandu-trust")
  await app.press("id:confirm")
  await app.waitFor("id:catalog-action-error")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})

test("new schedules are previewed before approval and sent as paused by default", async () => {
  const network = routes()
  let stored: unknown
  const path = api + "schedules"
  network[path] = () => ({ body: { schedules: stored ? [stored] : [] } })
  network["POST " + path + "/preview"] = () => ({ body: { timezone: "UTC", next_fire_at: "2027-06-06T09:00:00Z" } })
  network["POST " + path] = (r) => {
    const data = JSON.parse(r.body!)
    expect(data.enabled).toBe(false)
    expect(data.trigger).toEqual({ type: "daily", hour: 9, minute: 0, second: 0 })
    stored = { ...task(false), ...data }
    return { body: stored }
  }
  const app = await start(network)
  await app.press("id:tab-schedules")
  await app.waitFor("id:catalog-empty")
  await app.press("id:catalog-create")
  await app.type("id:catalog-field-name", "Test schedule")
  await app.press("id:catalog-field-type")
  await app.press("text:每天")
  await app.type("id:catalog-field-message", "准备报告")
  await app.press("id:catalog-preview")
  await app.waitFor("id:catalog-preview-result")
  expect(app.requests().some((r) => r.method === "POST" && r.url === path)).toBe(false)
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:Test schedule")
})

test("removal of a permission rule compares the observed revision and preserves other rules", async () => {
  const network = routes()
  let rev = 1,
    rules = ["Read(*)", "Write(*)"]
  const path = api + "bamboo/permission/ask-rules"
  network[policyPath] = () => ({ body: { mode: "bypass", revision: rev } })
  network[path] = () => ({ body: { rules, revision: rev } })
  network["PUT " + path] = (r) => {
    expect(JSON.parse(r.body!)).toEqual({ rules: ["Write(*)"], expected_revision: 1 })
    rules = ["Write(*)"]
    rev++
    return { body: { rules, revision: rev } }
  }
  const app = await start(network)
  await app.press("id:tab-permissions")
  await app.waitFor("text:Read")
  await app.press("id:catalog-card-0")
  await app.press("id:catalog-action-remove")
  await app.press("id:confirm")
  await app.waitFor("text:策略更新 1")
  expect(app.shows("text:Read")).toBe(false)
})
const memoryItem = {
  id: "project-memory",
  title: "原生界面",
  type: "project",
  status: "active",
  scope: "project",
  project_key: "project-1",
  summary: "统一现有入口",
  tags: ["settings"],
}
function projectMemoryNetwork() {
  const network = routes(),
    actions: string[] = []
  let project = "project-1",
    archived = false
  for (const [id, kind] of [
    ["child-1", "child"],
    ["root-1", "root"],
  ]) {
    network[api + "sessions/" + id] = () => ({
      body: { session: { id, kind, title: "项目对话", project_id: project, root_session_id: "root-1" } },
    })
  }
  network["POST " + api + "tools/execute"] = (r) => {
    const body = JSON.parse(r.body!)
    expect(body.tool_name).toBe("memory")
    expect(body.session_id).toBe("root-1")
    const params = Object.fromEntries(
      body.parameters.map((entry: { name: string; value: string }) => [entry.name, JSON.parse(entry.value)]),
    )
    expect(params.project_key).toBe(undefined)
    const action = params.action
    actions.push(action)
    const reply = (payload: unknown) => ({
      body: {
        result: JSON.stringify({
          tool_name: "memory",
          display_preference: "Default",
          success: true,
          result: JSON.stringify(payload),
        }),
      },
    })
    if (action === "query") {
      const items = archived ? [] : [memoryItem]
      return reply({
        action,
        success: true,
        data: {
          items,
          returned_count: items.length,
          matched_count: items.length,
          remaining_count: 0,
          truncated: false,
        },
      })
    }
    if (action === "get")
      return reply({
        action,
        id: memoryItem.id,
        memory: {
          frontmatter: {
            ...memoryItem,
            created_at: "2026-10-01T10:20:30Z",
            updated_at: "2026-11-02T10:20:30Z",
            retrieval: { keywords: ["界面"], entities: ["Lotus"] },
          },
          body: "原生组件规范",
          body_truncated: false,
          retrieval_metadata_truncated: false,
        },
      })
    if (action === "write") {
      expect(params.options).toEqual({ allow_merge_if_similar: false })
      return reply({ action, memory: { ...memoryItem, id: "new", title: params.title } })
    }
    expect(action).toBe("purge")
    expect(params.mode).toBe("archived")
    archived = true
    return reply({ action, id: memoryItem.id, status: "archived" })
  }
  return {
    network,
    actions,
    reassign: () => {
      project = "project-2"
    },
  }
}
test("project memory queries use the root session and archive only after rechecking the detail", async () => {
  const { network, actions } = projectMemoryNetwork()
  const app = await start(network)
  await app.press("id:tab-jiandu")
  await app.waitFor("text:全局记忆")
  await app.press("id:memory-open")
  await app.waitFor("text:原生界面")
  await app.press("id:memory-detail-project-memory")
  await app.waitFor("text:原生组件规范")
  await app.press("id:memory-archive")
  expect(actions).toEqual(["query", "get"])
  await app.press("id:confirm")
  await app.waitFor("text:已归档项目记忆")
  await app.waitUntil(() => actions.length === 5)
  expect(actions).toEqual(["query", "get", "get", "purge", "query"])
})
for (const changed of [true, false])
  test(
    changed
      ? "project reassignment cancels an approved memory write"
      : "project memory creation checks overlap before approval",
    async () => {
      const mock = projectMemoryNetwork()
      const app = await start(mock.network)
      await app.press("id:tab-jiandu")
      await app.waitFor("text:全局记忆")
      await app.press("id:memory-open")
      await app.waitFor("text:原生界面")
      await app.press("id:memory-create")
      await app.type("id:catalog-field-title", "操作规范")
      await app.type("id:catalog-field-content", "保留用户操作中的确认流程")
      await app.press("id:confirm")
      await app.waitUntil(() => app.texts().some((t) => t.includes("发现相似记忆")))
      expect(mock.actions).toEqual(["query", "query", "query"])
      if (changed) mock.reassign()
      await app.press("id:confirm")
      await app.waitFor(changed ? "id:memory-error" : "text:已创建项目记忆")
      expect(mock.actions.includes("write")).toBe(!changed)
    },
  )
for (const cause of ["login", "archive", "403", "child 503", "root 503", "after write"]) {
  test("project memory retires revoked work and preserves only unsent edits · " + cause, async () => {
    const { network, actions } = projectMemoryNetwork()
    const session = api + "sessions/" + (cause === "root 503" ? "root-1" : "child-1")
    const tool = "POST " + api + "tools/execute"
    const previous = network[session], execute = network[tool]
    let blocked = false
    network[session] = r => blocked ? { status: cause === "403" ? 403 : 503 } :
      typeof previous === "function" ? previous(r) : previous
    network[tool] = r => {
      const result = typeof execute === "function" ? execute(r) : execute
      return cause === "after write" && actions.includes("write") ? { status: 503 } : result
    }
    const a = await start(network, 920, "manual")
    await a.press("id:tab-jiandu")
    await a.waitFor("text:全局记忆")
    await a.press("id:memory-open")
    await a.waitFor("text:原生界面")
    if (cause === "archive") {
      await a.press("id:memory-detail-project-memory")
      await a.waitFor("text:原生组件规范")
      await a.press("id:memory-archive")
    } else {
      await a.press("id:memory-create")
      await a.type("id:catalog-field-title", "操作规范")
      await a.type("id:catalog-field-content", "独立草稿")
      await a.press("id:confirm")
      await a.waitUntil(() => a.texts().some(t => t.includes("发现相似记忆")))
    }
    if (cause === "login" || cause === "archive") {
      await a.keyboard.press("mod+j")
      await a.waitFor("text:replaced")
      expect(a.shows("id:confirm") || a.shows("text:原生组件规范") || a.shows("text:原生界面")).toBe(false)
      expect(a.shows("text:已同步")).toBe(true)
      expect(actions.includes("write") || actions.includes("purge")).toBe(false)
      return
    }
    blocked = cause !== "after write"
    await a.press("id:confirm")
    if (cause.endsWith("503")) {
      await a.waitFor("id:catalog-action-error")
      expect(actions.includes("write")).toBe(false)
      await a.press("id:cancel")
      expect(a.value("id:catalog-field-content")).toBe("独立草稿")
      blocked = false
      await a.press("id:confirm")
      await a.waitUntil(() => a.texts().some(t => t.includes("发现相似记忆")))
      await a.press("id:confirm")
      await a.waitFor("text:已创建项目记忆")
    } else {
      await a.waitUntil(() => a.shows("id:memory-error") || a.shows("id:catalog-error"))
      expect(a.shows("text:原生界面")).toBe(false)
      expect(a.shows("id:confirm")).toBe(false)
      expect(a.shows("text:已同步")).toBe(true)
    }
    expect(actions.filter(a => a === "write").length).toBe(cause === "403" ? 0 : 1)
  })
}
test("skill search indexes the explicit tools, license, and compatibility", async () => {
  const network = routes()
  network[skillPath] = {
    body: {
      skills: [{ id: "writer", name: "写作", license: "MIT", compatibility: "macOS", tool_refs: ["document_read"] }],
    },
  }
  const app = await start(network)
  await app.press("id:tab-skills")
  await app.waitFor("text:写作")
  await app.type("id:catalog-search", "document_read")
  expect(app.shows("text:写作")).toBe(true)
  await app.press("id:catalog-card-0")
  await app.waitUntil(() => app.texts().some((t) => t.includes("许可证  MIT")))
})
test("MCP JSON merge summarizes only public ids before submitting and verifies the returned inventory", async () => {
  const network = routes()
  const json = { mcpServers: { extra: { command: "fixture", disabled: true, env: { TOKEN: "never-render" } } } }
  let added = false
  network[mcp] = () => ({
    body: {
      servers: added
        ? [
            server(false),
            {
              ...server(false),
              id: "extra",
              name: "Extra",
              config: { transport: { type: "stdio", command: "fixture", args: [], env: { TOKEN: "***" } } },
            },
          ]
        : [server(false)],
    },
  })
  network["POST " + mcp + "/import"] = (r) => {
    expect(JSON.parse(r.body!)).toEqual({ mode: "merge", ...json })
    added = true
    return { body: { mode: "merge", added: 1, updated: 0, removed: 0, server_ids: ["extra"] } }
  }
  const app = await start(network)
  await app.press("id:catalog-import")
  await app.type("id:catalog-field-json", JSON.stringify(json))
  await app.press("id:confirm")
  expect(app.texts().join().includes("never-render")).toBe(false)
  expect(added).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:Extra")
})
test("MCP replacement will not erase servers that appeared after review", async () => {
  const network = routes()
  let changed = false
  network[mcp] = () => ({
    body: { servers: changed ? [server(false), { ...server(false), id: "later" }] : [server(false)] },
  })
  const app = await start(network)
  await app.press("id:catalog-import")
  await app.press("id:catalog-field-mode")
  await app.press("text:完全替换现有服务")
  await app.type("id:catalog-field-json", JSON.stringify({ mcpServers: { extra: { command: "fixture" } } }))
  await app.press("id:confirm")
  changed = true
  await app.press("id:confirm")
  await app.waitFor("id:catalog-action-error")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})
test("publisher trust binds the exact observed Ed25519 catalog and confirms the fresh trusted status", async () => {
  const network = routes()
  const path = api + "plugins/publishers",
    key = "a".repeat(64)
  let trusted = false
  network[path] = () => ({
    body: {
      expected_revision: trusted ? 2 : 1,
      publisher_mode: "explicit",
      enforcement: "strict",
      custom_key_count: 0,
      npm_source: { source: "auto" },
      publishers: [
        {
          id: "demo",
          key: { algorithm: "ed25519", public_key: key, label: "Demo" },
          trusted,
          revoked: false,
        },
      ],
    },
  })
  network["POST " + path] = (r) => {
    expect(JSON.parse(r.body!)).toEqual({
      expected_revision: 1,
      expected_publishers: { demo: "ed25519:" + key },
      change: { type: "trust", publisher_id: "demo" },
    })
    trusted = true
    return { status: 204 }
  }
  const app = await start(network)
  await app.press("id:tab-plugins")
  await app.waitFor("id:publishers")
  await app.press("id:publishers")
  await app.waitFor("id:trust-demo")
  await app.press("id:trust-demo")
  expect(trusted).toBe(false)
  expect(app.texts().join().includes(key)).toBe(true)
  await app.press("id:confirm")
  await app.waitFor("text:已核对发布者与软件源配置。")
})
test("MiniLM install is explicit and checks the server state before issuing a single POST", async () => {
  const network = routes()
  const path = api + "plugins/models/minilm"
  const current = { status: "missing", total_bytes: 500000, received_bytes: 0 }
  network[path] = () => ({ body: current })
  network["POST " + path + "/install"] = () => {
    current.status = "ready"
    current.received_bytes = 500000
    return { body: current }
  }
  const app = await start(network)
  await app.press("id:tab-plugins")
  await app.waitFor("id:model-status")
  await app.press("id:model-status")
  await app.waitFor("id:model-install")
  await app.press("id:model-install")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  await app.press("id:confirm")
  await app.waitUntil(() => current.status === "ready" && !app.shows("id:model-install"))
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})

test("MCP and plugin statuses translate while keeping diagnostics out of the UI", async () => {
  const app = await start({
    ...routes(),
    [api + "plugins"]: {
      body: {
        plugins: [
          {
            id: "demo",
            name: "Demo",
            version: "1.0",
            status: "installed",
            source: { type: "npm" },
            service_status: [
              { id: "agent", state: "crashed", restart_count: 2 },
              { id: "bridge", state: "private-state", restart_count: 0 },
            ],
          },
        ],
      },
    },
  })
  await app.waitFor("text:标准输入输出 · 已关闭")
  await app.press("id:catalog-english")
  await app.waitFor("text:Standard I/O · Off")
  await app.press("id:tab-plugins")
  await app.waitFor("id:catalog-card-0")
  await app.press("id:catalog-card-0")
  await app.waitFor("id:catalog-detail")
  expect(app.texts().join("\n").includes("agent · Crashed · Restarts: 2\nbridge · Unknown · Restarts: 0")).toBe(true)
  expect(app.texts().join().includes("private-state")).toBe(false)
  expect(app.requests().every((r) => r.method === "GET")).toBe(true)
})
