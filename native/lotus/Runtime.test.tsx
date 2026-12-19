import { open, expect, test, type OpenOptions } from "nsh/test"
const base = "http://127.0.0.1:19321/api/v1/",
  env = base + "bamboo/env-vars"
const openTab = async (tab: string, network: OpenOptions["network"]) => {
  const app = await open("./RuntimeFixture.tsx", { platform: "macos", width: 930, height: 850, network })
  await app.press("id:" + tab)
  expect(app.requests().length).toBe(0)
  await app.press("id:owner")
  return app
}
const entries = [
  { name: "APP_TOKEN", secret: true, has_value: true, value: "never-render" },
  { name: "HTTP_PROXY", secret: false, has_value: true, value: "never-render" },
]
test("environment secrets stay masked, revision conflict is never replayed", async () => {
  const app = await openTab("env", {
    [env]: { body: { revision: 8, entries } },
    ["POST " + env]: { status: 409, body: { error: "never-render" } },
  })
  await app.waitFor("text:APP_TOKEN")
  expect(app.texts().join().includes("never-render")).toBe(false)
  await app.type("id:runtime-query", "token")
  expect(app.count("text:HTTP_PROXY")).toBe(0)
  await app.press("id:runtime-edit-APP_TOKEN")
  await app.type("id:runtime-value", "new-secret")
  await app.press("id:confirm")
  await app.waitFor("text:设置已被修改，请刷新后重试")
  expect(app.texts().join().includes("never-render")).toBe(false)
  const changes = app.requests().filter((r) => r.method === "POST")
  expect(changes.length).toBe(1)
  expect(JSON.parse(changes[0].body!)).toEqual({
    expected_revision: 8,
    name: "APP_TOKEN",
    secret: true,
    credential_change: { action: "replace", value: "new-secret" },
  })
  await app.press("id:cancel")
  await app.waitFor("text:ready")
})
test("only the selected backend section loads and image fallback is confirmed", async () => {
  let enabled = false
  const app = await openTab("system", {
    [base + "bamboo/config"]: () => ({
      body: {
        context_management: { strategy: "retrieval_window" },
        hooks: { image_fallback: { enabled } },
        http_proxy: "never-render",
      },
    }),
    ["PATCH " + base + "bamboo/config/sections/hooks"]: (r) => {
      const data = JSON.parse(r.body!)
      expect(data.base).toEqual({ image_fallback: { enabled: false } })
      enabled = data.changes.image_fallback.enabled
      return { body: {} }
    },
  })
  await app.waitFor("id:runtime-image")
  await app.press("id:runtime-image")
  expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(0)
  await app.press("id:confirm")
  await app.waitFor("text:更改已保存")
  expect(enabled).toBe(true)
  await app.press("id:owner")
  expect(app.count("id:runtime-image")).toBe(0)
})
test("cluster list excludes credentials and tolerates absent empty groups", async () => {
  const app = await openTab("clusters", {
    [base + "bamboo/config/sections/cluster-fabric"]: {
      body: {
        revision: 1,
        data: {
          nodes: [
            {
              id: "demo",
              label: "本地节点",
              enabled: true,
              placement: { type: "ssh", auth: { password: "never-render" } },
            },
          ],
        },
      },
    },
  })
  await app.waitFor("text:本地节点")
  expect(app.texts().join().includes("never-render")).toBe(false)
})
test("notification write preserves unrelated choices and rechecks authority", async () => {
  const p = base + "notifications/preferences"
  let prefs = {
    enabled: true,
    on_clarification: true,
    on_tool_approval: true,
    on_context_pressure: true,
    on_subagent_complete: true,
    on_background_task_complete: true,
    on_run_complete: false,
    on_run_failed: false,
  }
  const app = await openTab("notifications", {
    [p]: () => ({ body: prefs }),
    ["PUT " + p]: (r) => {
      prefs = JSON.parse(r.body!)
      return { body: prefs }
    },
    [base + "bamboo/config/notifications"]: { body: { data: { ntfy: { enabled: true, topic: "never-render" } } } },
  })
  await app.waitFor("id:runtime-on_run_complete")
  await app.press("id:runtime-on_run_complete")
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(0)
  await app.press("id:confirm")
  await app.waitFor("text:更改已保存")
  expect(prefs.on_run_complete).toBe(true)
  expect(prefs.on_run_failed).toBe(false)
  expect(app.texts().join().includes("never-render")).toBe(false)
})
test("share export excludes all credentials, endpoints and values", async () => {
  const app = await openTab("config-share", {
    [env]: { body: { revision: 3, entries } },
    [base + "bamboo/settings/provider-instances"]: {
      body: { instances: [{ id: "demo", label: "Sample", type: "openai", config: { api_key: "never-render" } }] },
    },
    ["POST " + base + "bamboo/config/share/preview"]: {
      body: {
        preview: {
          contains_secrets: false,
          providers: [{ id: "demo", conflict: true, has_api_key: false, has_base_url: false }],
          env: [{ name: "APP_TOKEN", has_value: false, conflict: true }],
          scenarios: [],
          subagent_models: [],
        },
      },
    },
    ["POST " + base + "bamboo/config/share/export"]: { body: { share_string: "BAMBOO-SHARE:1:never-render" } },
  })
  await app.waitFor("text:Sample")
  await app.press("id:runtime-provider:demo")
  await app.press("id:runtime-env:APP_TOKEN")
  await app.press("id:runtime-copy")
  await app.press("id:confirm")
  await app.waitUntil(() => app.texts().some((t) => t === "分享码已复制" || t === "已请求复制分享码"))
  const body = JSON.parse(app.requests().find((r) => r.method === "POST")!.body!)
  expect(body).toEqual({
    selection: {
      providers: ["demo"],
      env: { APP_TOKEN: false },
      provider_base_urls: [],
      provider_api_keys: [],
      scenarios: [],
      subagent_models: [],
    },
    include_secrets: false,
  })
  expect(app.texts().join().includes("never-render")).toBe(false)
})
test("date range dropdown stays native and retries refresh", async () => {
  const app = await openTab("metrics", {})
  await app.waitFor("id:runtime-message")
  await app.press("id:runtime-period")
  await app.press("text:最近 30 天")
  await app.waitUntil(() => app.requests().some((r) => r.url.includes("timeline?days=30")))
})

test("switching tabs and losing owner access removes previous runtime data", async () => {
  const app = await openTab("env", {
    [env]: { body: { revision: 8, entries } },
    [base + "bamboo/config/sections/cluster-fabric"]: {
      body: { revision: 2, data: { nodes: [], clusters: [{ name: "Empty team" }] } },
    },
  })
  await app.waitFor("text:APP_TOKEN")
  await app.press("id:clusters")
  await app.waitFor("text:Empty team")
  expect(app.count("text:APP_TOKEN")).toBe(0)
  await app.press("id:owner")
  expect(app.count("text:Empty team")).toBe(0)
})
test("an explicit save sends only the changed field, and cancel sends nothing", async () => {
  let current: number | null = null
  const app = await openTab("system", {
    [base + "bamboo/config"]: () => ({ body: { subagents: { max_concurrent: current }, https_proxy: "never-render" } }),
    ["PATCH " + base + "bamboo/config/sections/subagents"]: (r) => {
      const patch = JSON.parse(r.body!)
      expect(patch).toEqual({ base: { max_concurrent: null }, changes: { max_concurrent: 4 } })
      current = patch.changes.max_concurrent
      return { body: {} }
    },
  })
  await app.waitFor("id:runtime-number-max_concurrent")
  await app.press("id:runtime-number-max_concurrent")
  await app.type("id:runtime-number", "12")
  await app.press("id:cancel")
  expect(app.requests().length).toBe(1)
  await app.press("id:runtime-number-max_concurrent")
  await app.type("id:runtime-number", "4")
  await app.press("id:confirm")
  await app.waitFor("text:更改已保存")
  expect(current).toBe(4)
  expect(app.texts().join().includes("never-render")).toBe(false)
})
test("unverified share exports are withheld", async () => {
  const app = await openTab("config-share", {
    [env]: { body: { revision: 1, entries } },
    [base + "bamboo/settings/provider-instances"]: { body: { instances: [] } },
    ["POST " + base + "bamboo/config/share/export"]: { body: { share_string: "BAMBOO-SHARE:1:never-render" } },
    ["POST " + base + "bamboo/config/share/preview"]: {
      body: {
        preview: {
          contains_secrets: true,
          env: [{ name: "APP_TOKEN", has_value: true, conflict: true }],
          providers: [],
          scenarios: [],
          subagent_models: [],
        },
      },
    },
  })
  await app.waitFor("text:APP_TOKEN")
  await app.press("id:runtime-env:APP_TOKEN")
  await app.press("id:runtime-copy")
  await app.press("id:confirm")
  await app.waitFor("text:无法安全导出或复制分享码，请刷新后重试。")
  expect(app.texts().join().includes("never-render")).toBe(false)
})
test("the date range retains per-model results when the unified summary fails", async () => {
  const t = new Date(),
    end = t.toISOString().slice(0, 10)
  t.setUTCDate(t.getUTCDate() - 6)
  const range = "?start_date=" + t.toISOString().slice(0, 10) + "&end_date=" + end
  const app = await openTab("metrics", {
    [base + "metrics/v2/summary" + range]: { status: 500 },
    [base + "metrics/summary" + range]: {
      body: { total_tokens: { total_tokens: 60 }, total_sessions: 2, total_tool_calls: 1 },
    },
    [base + "metrics/by-model" + range]: {
      body: [{ model: "Lotus demo", tokens: { total_tokens: 60 }, sessions: 2, rounds: 4, tool_calls: 1 }],
    },
  })
  await app.waitFor("text:Lotus demo")
  expect(app.shows("text:部分指标不可用，仅显示已返回的数据。")).toBe(true)
  expect(app.texts().some((t) => t.includes("聊天 60 tokens"))).toBe(true)
})
test("context selection is staged and cancel leaves the active policy intact", async () => {
  const app = await openTab("system", {
    [base + "bamboo/config"]: { body: { context_management: { strategy: "retrieval_window" } } },
  })
  await app.waitFor("id:runtime-strategy")
  await app.press("id:runtime-strategy")
  await app.press("text:完整摘要")
  await app.waitFor("id:confirm")
  await app.press("id:cancel")
  await app.waitFor("text:检索窗口")
  expect(app.requests().length).toBe(1)
})
test("variable types are explicit and plain values are never projected", async () => {
  let items: typeof entries = []
  const app = await openTab("env", {
    [env]: () => ({ body: { revision: items.length + 10, entries: items } }),
    ["POST " + env]: (r) => {
      const input = JSON.parse(r.body!)
      expect(input).toEqual({ name: "APP_MODE", value: "never-render", secret: false, expected_revision: 10 })
      items = [{ ...input, has_value: true }]
      return { body: { revision: 11, entries: items } }
    },
  })
  await app.waitFor("text:尚未添加环境变量")
  await app.press("id:runtime-add")
  await app.type("id:runtime-name", "APP_MODE")
  await app.press("id:runtime-kind")
  await app.press("text:普通变量")
  await app.type("id:runtime-value", "never-render")
  await app.press("id:confirm")
  await app.waitFor("text:更改已保存")
  expect(app.texts().join().includes("never-render")).toBe(false)
})
