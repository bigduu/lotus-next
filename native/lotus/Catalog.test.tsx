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
async function start(network: Routes = routes(), width = 920) {
  const app = await open("./CatalogFixture.tsx", { width, height: 780, platform: "macos", network })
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
