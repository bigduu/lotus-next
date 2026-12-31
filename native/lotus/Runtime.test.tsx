import { chooseSplit } from "./chatMenuHarness"
import { trustedLink } from "./RuntimeAccess"
import { open, expect, test, type App, type OpenOptions } from "nsh/test"
import { pressWhenReady } from "./settingsTestActions"
const base = "http://127.0.0.1:19321/api/v1/",
  env = base + "bamboo/env-vars"
const openTab = async (tab: string, network: OpenOptions["network"], stateFirst = false) => {
  const app = await open("./RuntimeFixture.tsx", { platform: "macos", width: 930, height: 850, network })
  if (stateFirst) await app.press("id:state-first")
  await app.press("id:" + tab)
  expect(app.requests().length).toBe(0)
  await app.press("id:owner")
  return app
}
const entries = [
  { name: "APP_TOKEN", secret: true, has_value: true, description: "never-render label", value: "never-render" },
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
    description: "never-render label",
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
test("node logs load only on request, redact secrets, recheck node and clear on access loss", async () => {
  const logs = base + "bamboo/settings/nodes/demo/logs?lines=200"
  let count = 0
  const app = await openTab("clusters", {
    [base + "bamboo/config/sections/cluster-fabric"]: {
      body: {
        revision: 3,
        data: { nodes: [{ id: "demo", label: "Demo", enabled: true, placement: { type: "local" } }] },
      },
    },
    [logs]: () => ({
      body: {
        id: ++count === 1 ? "demo" : "wrong",
        logs:
          count === 1
            ? "\u001b[32mhealthy\u001b[0m\nAuth\u0000orization: Bearer never-render\n-----BEGIN PRIVATE KEY-----\nnever-render\n-----END PRIVATE KEY-----"
            : "never-render",
        error: "never-render",
      },
    }),
  })
  await app.waitFor("id:node-logs-demo")
  expect(count).toBe(0)
  await app.press("id:node-logs-demo")
  await app.waitUntil(() => app.texts().join().includes("healthy"))
  expect(app.texts().join().includes("never-render")).toBe(false)
  expect(app.texts().join().includes("[32m")).toBe(false)
  await app.press("id:node-log-refresh")
  await app.waitFor("text:读取日志失败")
  expect(app.texts().join().includes("never-render")).toBe(false)
  expect(app.texts().join().includes("healthy")).toBe(false)
  await app.press("id:node-log-close")
  await app.press("id:owner")
  expect(app.count("id:node-logs-demo")).toBe(0)
  expect(count).toBe(2)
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

async function confirmShareExport(app: App, selected: number) {
  const copy = "id:runtime-copy"
  const confirm = "id:modal >> id:confirm"
  await app.waitUntil(() => app.shows("text:导出 (" + selected + ")") && app.shows(copy) && app.enabled(copy))
  await pressWhenReady(app, copy)
  await app.waitUntil(() => app.shows("id:modal >> id:export-secrets") && app.shows(confirm) && app.enabled(confirm))
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
  await pressWhenReady(app, confirm)
}

test("share export excludes all credentials, endpoints and values", async () => {
  const app = await openTab("config-share", {
    [env]: { body: { revision: 3, entries } },
    [base + "bamboo/settings/provider-instances"]: {
      body: {
        instances: [
          { id: "demo", label: "Sample", type: "openai", enabled: true, config: { api_key: "never-render" } },
        ],
      },
    },
    ["POST " + base + "bamboo/config/share/preview"]: {
      body: {
        preview_token: "opaque",
        expected_revisions: { providers: 1, env: 3, credentials: 1 },
        apply_blocked: false,
        preview: {
          contains_secrets: false,
          providers: [
            {
              id: "demo",
              provider_type: "openai",
              label: "Sample",
              conflict: true,
              has_api_key: false,
              has_base_url: false,
              replace_allowed: true,
              retains_existing_api_key: true,
              credential_origin_risk: false,
            },
          ],
          env: [{ name: "APP_TOKEN", secret: true, has_value: false, conflict: true }],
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
  await confirmShareExport(app, 2)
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
  expect(app.requests().filter((r) => r.method !== "GET").length).toBe(0)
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
        preview_token: "opaque",
        expected_revisions: { providers: 1, env: 3, credentials: 1 },
        apply_blocked: false,
        preview: {
          contains_secrets: true,
          env: [{ name: "APP_TOKEN", secret: true, has_value: true, conflict: true }],
          providers: [],
          scenarios: [],
          subagent_models: [],
        },
      },
    },
  })
  await app.waitFor("text:APP_TOKEN")
  await app.press("id:runtime-env:APP_TOKEN")
  await confirmShareExport(app, 1)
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
  expect(
    app
      .requests()
      .map((r) => r.method + " " + r.url)
      .sort(),
  ).toEqual(["GET " + base + "bamboo/config", "GET " + base + "bamboo/tools"])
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

const configPath = base + "bamboo/config"
const effectivePath = configPath + "?effective_context_strategy=true"
const corePath = configPath + "/sections/core"

test("empty legacy settings show retrieval without advertising state-first or writing defaults", async () => {
  const app = await openTab("system", { [configPath]: { body: {} }, [corePath]: { body: { data: {} } } })
  await app.waitFor("text:检索窗口")
  await app.press("id:runtime-strategy")
  await app.waitFor("text:消息摘要")
  expect(app.count("text:状态优先")).toBe(0)
  expect(app.requests().some((r) => r.url === effectivePath || r.method !== "GET")).toBe(false)
})

test("the first strategy is retrieval even when summaries are selected", async () => {
  const app = await openTab("system", { [configPath]: { body: { context_management: { strategy: "summary" } } } })
  await app.waitFor("text:完整摘要")
  await app.press("id:runtime-strategy")
  await app.waitFor("role:option[检索窗口]")
  await app.keyboard.press("home")
  await app.keyboard.press("enter")
  await app.waitFor("text:改为「检索窗口」，下次运行生效。")
  await app.press("id:cancel")
  await app.waitFor("text:完整摘要")
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
})

test("an omitted raw strategy uses the observed core base and the effective value for display", async () => {
  let saved = false
  const app = await openTab(
    "system",
    {
      [effectivePath]: () => ({ body: { effective_context_strategy: saved ? "summary" : "state_first" } }),
      [corePath]: () => ({ body: { data: { context_management: { strategy: saved ? "summary" : "state_first" } } } }),
      ["PATCH " + corePath]: (r) => {
        expect(JSON.parse(r.body!)).toEqual({
          base: { context_management: { strategy: "state_first" } },
          changes: { context_management: { strategy: "summary" } },
        })
        saved = true
        return { body: {} }
      },
    },
    true,
  )
  await app.waitFor("text:状态优先")
  await app.press("id:runtime-strategy")
  await app.press("text:完整摘要")
  await app.press("id:confirm")
  await app.waitFor("text:更改已保存")
  expect(app.shows("text:完整摘要")).toBe(true)
})

for (const stateFirst of [false, true])
  test(
    "legacy summary activates a history-backed " + (stateFirst ? "state-first" : "retrieval") + " strategy atomically",
    async () => {
      let saved = false
      const strategy = stateFirst ? "state_first" : "retrieval_window"
      const app = await openTab(
        "system",
        {
          [stateFirst ? effectivePath : configPath]: () => ({
            body: {
              context_management: {
                strategy: saved ? strategy : "summary",
                retrieval_window: {
                  history_tool_required: saved,
                  fallback_strategy: "summary",
                  trigger_usage_ratio: 0.76,
                },
              },
            },
          }),
          ["PATCH " + corePath]: (r) => {
            expect(JSON.parse(r.body!)).toEqual({
              base: { context_management: { strategy: "summary", retrieval_window: { history_tool_required: false } } },
              changes: { context_management: { strategy, retrieval_window: { history_tool_required: true } } },
            })
            saved = true
            return { body: {} }
          },
        },
        stateFirst,
      )
      await app.waitFor("text:完整摘要")
      await app.press("id:runtime-strategy")
      await app.press(stateFirst ? "text:状态优先" : "text:检索窗口")
      expect(saved).toBe(false)
      await app.press("id:confirm")
      await app.waitFor("text:更改已保存")
      expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(1)
    },
  )

test("effective strategy overrides a different raw selection; missing policy confirmation cannot report success", async () => {
  let saved = false
  const app = await openTab(
    "system",
    {
      [effectivePath]: () => ({
        body: {
          effective_context_strategy: saved ? "state_first" : "message_summary",
          context_management: { strategy: saved ? "state_first" : "summary" },
        },
      }),
      ["PATCH " + corePath]: (r) => {
        expect(JSON.parse(r.body!)).toEqual({
          base: { context_management: { strategy: "summary", retrieval_window: null } },
          changes: {
            context_management: {
              strategy: "state_first",
              retrieval_window: { history_tool_required: true, fallback_strategy: "none" },
            },
          },
        })
        saved = true
        return { body: {} }
      },
    },
    true,
  )
  await app.waitFor("text:消息摘要")
  await app.press("id:runtime-strategy")
  await app.press("text:状态优先")
  await app.press("id:confirm")
  await app.waitFor("text:未能确认更改，请刷新后核对")
  expect(saved).toBe(true)
  expect(app.count("text:更改已保存")).toBe(0)
})

test("an implicit display fallback is insufficient confirmation of a retrieval write", async () => {
  let saved = false
  const app = await openTab("system", {
    [configPath]: () => ({
      body: saved
        ? {}
        : { context_management: { strategy: "summary", retrieval_window: { history_tool_required: true } } },
    }),
    [corePath]: { body: { data: {} } },
    ["PATCH " + corePath]: () => {
      saved = true
      return { body: {} }
    },
  })
  await app.waitFor("text:完整摘要")
  await app.press("id:runtime-strategy")
  await app.press("text:检索窗口")
  await app.press("id:confirm")
  await app.waitFor("text:未能确认更改，请刷新后核对")
  expect(app.count("text:更改已保存")).toBe(0)
})
test("activating adaptive retrieval guards the existing rounds and semantic policy", async () => {
  const policy = {
    history_tool_required: true,
    semantic_recovery: true,
    adaptive_remaining_rounds: 5,
    fallback_strategy: "summary",
  }
  const app = await openTab("system", {
    [configPath]: { body: { context_management: { strategy: "summary", retrieval_window: policy } } },
    ["PATCH " + corePath]: { status: 409 },
  })
  await app.waitFor("text:完整摘要")
  await app.press("id:runtime-strategy")
  await app.press("text:检索窗口")
  await app.press("id:confirm")
  await app.waitFor("text:设置已被修改，请刷新后重试")
  const guarded = { semantic_recovery: true, adaptive_remaining_rounds: 5 }
  const patches = app.requests().filter((r) => r.method === "PATCH")
  expect(patches.length).toBe(1)
  expect(JSON.parse(patches[0].body!)).toEqual({
    base: { context_management: { strategy: "summary", retrieval_window: guarded } },
    changes: { context_management: { strategy: "retrieval_window", retrieval_window: guarded } },
  })
})

const sharePath = base + "bamboo/config/share/"
const shareRevisions = { providers: 7, env: 4, credentials: 1 }
const shareReport = {
  preview_token: "never-render-token",
  expected_revisions: shareRevisions,
  apply_blocked: false,
  preview: {
    contains_secrets: true,
    providers: [
      {
        id: "unsafe",
        provider_type: "openai",
        has_api_key: false,
        has_base_url: true,
        source_origin: "https://new.example",
        target_origin: "https://old.example",
        replace_allowed: true,
        conflict: true,
        credential_origin_risk: true,
        retains_existing_api_key: true,
        api_key: "never-render-key",
      },
    ],
    env: [{ name: "TOKEN", has_value: true, secret: true, conflict: false }],
    scenarios: [],
    subagent_models: [],
  },
}
const importNetwork = {
  [env]: { body: { revision: 3, entries } },
  [base + "bamboo/settings/provider-instances"]: { body: { instances: [] } },
  ["POST " + sharePath + "preview"]: { body: shareReport },
}
test("guarded dismissal keeps a pending import preview visible and permits cancellation after failure", async () => {
  const app = await openTab("config-share", {
    ...importNetwork,
    ["POST " + sharePath + "preview"]: { status: 503, delay: 1700 },
  })
  const previews = () => app.requests().filter((r) => r.url === sharePath + "preview")
  await app.waitFor("text:APP_TOKEN")
  await app.press("id:runtime-preview")
  await app.type("id:runtime-share", "BAMBOO-SHARE:1:test-only")
  await app.press("id:confirm")
  await app.waitUntil(() => previews().length === 1)
  await app.keyboard.press("escape")
  expect(app.count("id:runtime-share")).toBe(1)
  await app.press("id:dismiss", { position: { x: 5, y: 6 } })
  await app.waitFor("id:runtime-preview-error")
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.count("id:modal"))
  await app.press("id:runtime-preview")
  await app.waitFor("id:runtime-share")
  expect(app.value("id:runtime-share")).toBe("")
  expect(previews().length).toBe(1)
  expect(app.requests().some((r) => r.url.endsWith("/apply"))).toBe(false)
})

test("guarded dismissal returns to import choices from final review without applying a bundle", async () => {
  const app = await openTab("config-share", importNetwork)
  await app.waitFor("text:APP_TOKEN")
  await app.press("id:runtime-preview")
  await app.type("id:runtime-share", "BAMBOO-SHARE:1:never-render")
  await app.press("id:confirm")
  await app.waitFor("id:catalog-field-choice-0")
  for (const way of ["backdrop", "escape"]) {
    await app.press("id:confirm")
    await app.waitUntil(() => !app.count("id:catalog-field-choice-0"))
    if (way === "escape") await app.keyboard.press("escape")
    else await app.press("id:dismiss", { position: { x: 5, y: 6 } })
    await app.waitFor("id:catalog-field-choice-0")
    expect(app.texts().join("").includes("never-render")).toBe(false)
  }
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.count("id:modal"))
  await app.press("id:runtime-preview")
  await app.waitFor("id:runtime-share")
  expect(app.value("id:runtime-share")).toBe("")
  expect(app.requests().some((r) => r.url.endsWith("/apply"))).toBe(false)
})

test("config import skips origin conflicts, verifies operation receipt and rechecks runtime before success", async () => {
  const app = await openTab("config-share", {
    ...importNetwork,
    ["POST " + sharePath + "apply"]: (r) => {
      const payload = JSON.parse(r.body!)
      expect(payload.choices).toEqual({
        providers: { unsafe: { action: "skip" } },
        env: { TOKEN: { action: "replace" } },
        scenarios: {},
        subagent_models: {},
      })
      expect(payload.expected_revisions).toEqual(shareRevisions)
      expect(payload.preview_token).toBe("never-render-token")
      expect(payload.passphrase).toBe("never-render-passphrase")
      return { body: { state: "committed", operation_id: payload.operation_id, revisions: shareRevisions } }
    },
    [base + "bamboo/config/live-health"]: {
      body: {
        providers: { revision: 7, status: "healthy" },
        application: {
          sections: { providers: { revision: 7 }, env: { revision: 4 }, credentials: { revision: 1 } },
          consumers: [
            {
              id: "provider-runtime",
              state: "in_sync",
              applied_dependencies: { providers: 7, credentials: 1 },
              credential_source: { status: "observed_inputs", revision: 1 },
            },
          ],
        },
      },
    },
  })
  await app.waitFor("text:APP_TOKEN")
  await app.press("id:runtime-preview")
  await app.type("id:runtime-share", "BAMBOO-SHARE:1:never-render")
  await app.type("id:runtime-pass", "never-render-passphrase")
  await app.press("id:confirm")
  await app.waitFor("id:catalog-field-choice-0")
  expect(app.texts().join().includes("never-render")).toBe(false)
  expect(app.texts().join().includes("https://new.example")).toBe(true)
  await app.press("id:confirm")
  expect(app.requests().filter((r) => r.url.endsWith("/apply")).length).toBe(0)
  await app.press("id:confirm")
  await app.waitFor("text:已导入并核对设置")
  expect(app.requests().filter((r) => r.url.endsWith("/apply")).length).toBe(1)
})
test("blocked shares and malformed imported origins cannot be submitted", async () => {
  for (const report of [
    { ...shareReport, apply_blocked: true },
    {
      ...shareReport,
      preview: {
        ...shareReport.preview,
        providers: [{ ...shareReport.preview.providers[0], source_origin: "https://new.example/never-render" }],
      },
    },
  ]) {
    const app = await openTab("config-share", { ...importNetwork, ["POST " + sharePath + "preview"]: { body: report } })
    await app.waitFor("text:APP_TOKEN")
    await app.press("id:runtime-preview")
    await app.type("id:runtime-share", "BAMBOO-SHARE:1:never-render")
    await app.press("id:confirm")
    await app.waitFor("id:runtime-preview-error")
    expect(app.shows("id:catalog-field-choice-0")).toBe(false)
    expect(app.requests().filter((r) => r.url.endsWith("/apply")).length).toBe(0)
  }
})
test("uncertain import receipts are queried by operation id without submitting the bundle again", async () => {
  let id = ""
  const app = await openTab("config-share", {
    ...importNetwork,
    ["POST " + sharePath + "apply"]: (r) => {
      id = JSON.parse(r.body!).operation_id
      return { status: 503, body: { error: "never-render" } }
    },
  })
  await app.waitFor("text:APP_TOKEN")
  await app.press("id:runtime-preview")
  await app.type("id:runtime-share", "BAMBOO-SHARE:1:never-render")
  await app.press("id:confirm")
  await app.waitFor("id:catalog-field-choice-0")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:查询进度")
  await app.waitFor("id:runtime-import-status")
  await app.press("id:runtime-env:APP_TOKEN")
  expect(app.enabled("id:runtime-copy")).toBe(false)
  await app.press("id:runtime-preview")
  await app.waitUntil(() => app.requests().filter((r) => r.url === sharePath + "operations/" + id).length === 2)
  expect(app.requests().filter((r) => r.url.endsWith("/apply")).length).toBe(1)
  expect(app.texts().join().includes("never-render")).toBe(false)
})

test("pending imports suspend model completion, side chat and both panes, including a new split", async () => {
  const origin = base.slice(0, -8)
  const session = {
    id: "one",
    kind: "root",
    title: "核实配置",
    resume_interrupted: true,
    activity: "idle",
    permission_mode: "default",
    is_running: false,
    has_pending_question: false,
    execution_compatibility: { execution_allowed: true },
    root_orchestration_only: false,
    thinking_mode: "standard",
  }
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 812,
    storage: {
      "lotus.backend": origin,
      ["lotus.session." + origin]: "one",
      "lotus.preferences.v1": JSON.stringify({ completion: true, advanced: true }),
    },
    network: {
      ...importNetwork,
      [base + "bootstrap"]: {
        body: {
          schema_version: 1,
          api: { canonical_base_path: "/api/v1" },
          server: { product: "bamboo" },
          auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
        },
      },
      [base + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [session], total: 1 } },
      [base + "sessions/one"]: { headers: { etag: '"2"' }, body: { session } },
      [base + "sessions/one/side-chat"]: { body: { source_generation: "g", side_chat: null } },
      [base + "history/one"]: {
        body: { session_id: "one", messages: [], total_message_count: 0, truncated: false, is_delta: false },
      },
      [origin + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
      [base + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      ["POST " + sharePath + "apply"]: (r) => ({
        body: { state: "pending", operation_id: JSON.parse(r.body!).operation_id },
      }),
    },
  })
  await app.waitUntil(() => app.enabled("id:permission"))
  await app.waitFor("id:resume-turn")
  await app.press("id:settings")
  await app.type("id:settings-search", "configuration sharing")
  await app.press("id:tab-config-share")
  await app.waitFor("text:APP_TOKEN")
  await app.press("id:runtime-preview")
  await app.type("id:runtime-share", "BAMBOO-SHARE:1:never-render")
  await app.press("id:confirm")
  await app.waitFor("id:catalog-field-choice-0")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("id:runtime-import-status")
  await app.waitUntil(() => app.enabled("id:settings-back"))
  await app.press("id:settings-back")
  await app.waitFor("id:pending-import")
  expect(app.shows("id:resume-turn")).toBe(false)
  await app.type("id:message-input", "请勿发送")
  await app.wait(900)
  expect(app.requests().some((r) => r.url.endsWith("/chat/draft-completion"))).toBe(false)
  await app.press("id:side-chat")
  await app.waitUntil(() => app.enabled("id:side-question"))
  await app.type("id:side-question", "请勿发送")
  expect(app.enabled("id:side-send")).toBe(false)
  await app.press("id:close-panel")
  await chooseSplit(app)
  await app.waitUntil(() => app.count("id:pending-import") === 2)
})
const fabricPath = base + "bamboo/config/sections/cluster-fabric"
const settingsPath = base + "bamboo/settings/"
const clusterOwner = { body: {
  schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
  auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
} }
const localNode = {
  id: "local-1",
  label: "本机测试",
  placement: { type: "local" },
  trust_level: "untrusted",
  enabled: true,
  deploy: { auto_recover: false },
}
test("cluster member edit and deletion carry the latest fabric revision and preserve nodes", async () => {
  let rev = 2,
    clusters = [{ name: "design", description: "原说明", node_ids: ["local-1"] }]
  const app = await openTab("clusters", {
    [base + "bootstrap"]: clusterOwner,
    [fabricPath]: () => ({ body: { revision: rev, data: { nodes: [localNode], clusters } } }),
    ["PUT " + settingsPath + "clusters/design"]: (r) => {
      const body = JSON.parse(r.body!)
      expect(body).toEqual({ name: "design", description: "原说明", node_ids: [], expected_revision: 2 })
      clusters[0].node_ids = []
      return { body: { revision: ++rev } }
    },
    ["DELETE " + settingsPath + "clusters/design?expected_revision=3"]: () => {
      clusters = []
      return { body: { revision: ++rev } }
    },
  })
  await app.waitFor("id:runtime-edit-cluster:design")
  await app.press("id:runtime-edit-cluster:design")
  await app.press("id:catalog-field-member-0")
  await app.press("text:关闭")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:更改已保存")
  await app.press("id:runtime-delete-cluster:design")
  await app.press("id:confirm")
  await app.waitUntil(() => rev === 4 && !app.shows("text:design"))
  expect(app.shows("text:本机测试")).toBe(true)
})
test("local node lifecycle uses the revision query for preflight and deletion", async () => {
  let rev = 1,
    nodes: (typeof localNode)[] = []
  const app = await openTab("clusters", {
    [base + "bootstrap"]: clusterOwner,
    [fabricPath]: () => ({ body: { revision: rev, data: { nodes } } }),
    ["POST " + settingsPath + "nodes"]: (r) => {
      const body = JSON.parse(r.body!)
      expect(body.credential_changes).toEqual({
        password: { action: "clear" },
        private_key: { action: "clear" },
        passphrase: { action: "clear" },
      })
      expect(body.expected_revision).toBe(1)
      nodes = [localNode]
      return { body: { revision: ++rev, node_id: localNode.id } }
    },
    ["POST " + settingsPath + "nodes/local-1/test?expected_revision=2"]: () => ({
      body: { id: localNode.id, ok: true, revision: rev, preflight: "ok" },
    }),
    ["DELETE " + settingsPath + "nodes/local-1?expected_revision=2"]: () => {
      nodes = []
      return { body: { node_id: localNode.id, revision: ++rev } }
    },
  })
  await app.waitFor("id:runtime-node-add")
  await app.press("id:runtime-node-add")
  await app.type("id:catalog-field-label", "本机测试")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:更改已保存")
  await app.press("id:runtime-test-local-1")
  await app.press("id:confirm")
  await app.waitUntil(() => rev === 2 && app.texts().join("").includes("连接正常。未启动 Worker。"))
  await app.press("id:runtime-delete-local-1")
  await app.press("id:confirm")
  await app.waitUntil(() => rev === 3 && !app.shows("text:本机测试"))
})
test("SSH credential retention cannot silently follow a different target", async () => {
  const app = await openTab("clusters", {
    [fabricPath]: {
      body: {
        revision: 2,
        data: {
          nodes: [
            {
              ...localNode,
              id: "ssh",
              placement: {
                type: "ssh",
                host: "demo.example",
                port: 22,
                username: "user",
                auth: { method: "password", password: "never-render" },
              },
            },
          ],
          credential_status: {
            ssh: {
              password: { state: "configured" },
              private_key: { state: "missing" },
              passphrase: { state: "missing" },
            },
          },
        },
      },
    },
  })
  await app.waitFor("id:runtime-edit-ssh")
  await app.press("id:runtime-edit-ssh")
  expect(app.texts().join().includes("never-render")).toBe(false)
  await app.type("id:catalog-field-host", "new.example")
  await app.press("id:confirm")
  await app.waitFor("id:catalog-action-error")
  expect(app.requests().filter((r) => r.method !== "GET").length).toBe(0)
})

const LOADED_AT = "2026-09-04T01:02:03.456Z"
const UPDATED_AT = "2026-09-04T00:02:03Z"

const envelopeFixture = () => {
  const sectionData = {
    notifications: {
      desktop: { enabled: true },
      ntfy: {
        enabled: true,
        base_url: "https://ntfy.example",
        topic: "alerts",
        credential_ref: "notification.ntfy.token",
        configured: true,
      },
      bark: {
        enabled: false,
        base_url: "https://api.day.app",
        configured: false,
      },
    },
  }
  return {
    revision: 7,
    status: "healthy",
    source: "file",
    source_path: "/tmp/bamboo/notifications.json",
    loaded_at: LOADED_AT,
    last_error: null,
    section: {
      data: sectionData,
      revision: 7,
      loaded_at: LOADED_AT,
      source_path: "/tmp/bamboo/notifications.json",
      source_kind: "file",
      status: "healthy",
      last_error: null,
    },
    credential_revision: 3,
    credential_status: "healthy",
    credential_source: "file",
    credential_last_error: null,
    credential_health: {
      revision: 3,
      status: "healthy",
      source: "file",
      last_error: null,
    },
    data: {
      desktop: { enabled: true },
      ntfy: {
        enabled: true,
        base_url: "https://ntfy.example",
        topic: "alerts",
        credential: {
          credential_ref: "notification.ntfy.token",
          state: "configured",
          configured: true,
          source: "user",
          updated_at: UPDATED_AT,
        },
      },
      bark: {
        enabled: false,
        base_url: "https://api.day.app",
        credential: {
          credential_ref: null,
          state: "missing",
          configured: false,
        },
      },
    },
  }
}

const channelsRoute = base + "bamboo/config/notifications"
const eventPreferences = {
  enabled: true,
  on_clarification: true,
  on_tool_approval: true,
  on_context_pressure: true,
  on_subagent_complete: true,
  on_background_task_complete: true,
  on_run_complete: false,
  on_run_failed: false,
}
test("channel edits preserve independent credentials and verify the protected envelope", async () => {
  const current = envelopeFixture()
  const app = await openTab("notifications", {
    [base + "notifications/preferences"]: { body: eventPreferences },
    [channelsRoute]: () => ({ body: current }),
    ["PUT " + channelsRoute]: (r) => {
      const body = JSON.parse(r.body!)
      expect(body.expected_revision).toBe(7)
      expect(body.data.ntfy.credential_change).toEqual({ action: "keep" })
      expect(body.data.bark.credential_change).toEqual({ action: "keep" })
      current.revision = current.section.revision = 8
      current.data.ntfy.enabled = current.section.data.notifications.ntfy.enabled = false
      return { body: current }
    },
    ["POST " + base + "notifications/test"]: { body: { attempted: ["desktop"] } },
  })
  await app.waitFor("id:runtime-channel-edit")
  await app.press("id:runtime-channel-edit")
  await app.press("id:catalog-field-ntfy")
  await app.press("text:关闭 >> nth=1")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:更改已保存")
  await app.press("id:runtime-channel-test")
  await app.press("id:confirm")
  await app.waitFor("text:已尝试发送至 1 个通知渠道，请查看接收端。")
})
test("malformed credential-bearing notification envelopes remain read only", async () => {
  const current = envelopeFixture()
  const app = await openTab("notifications", {
    [base + "notifications/preferences"]: { body: eventPreferences },
    [channelsRoute]: { body: { ...current, token: "never-render" } },
  })
  await app.waitFor("text:ntfy")
  expect(app.shows("id:runtime-channel-edit")).toBe(false)
  expect(app.texts().join().includes("never-render")).toBe(false)
})

const accessPath = base + "bamboo/access/status",
  passwordPath = base + "bamboo/access/password",
  tailPath = base + "bamboo/tailscale"
const accessFixture = {
  [configPath]: { body: { context_management: { strategy: "summary" } } },
  [accessPath]: { body: { revision: 3, password_enabled: true, local_bypass: false, status: "healthy" } },
  [tailPath]: { body: { state: "ready", enabled: false, tailnet: "demo" } },
}
test("access password changes recheck the revision and never display submitted credentials", async () => {
  let rev = 3
  const app = await openTab("system", {
    ...accessFixture,
    [accessPath]: () => ({ body: { ...accessFixture[accessPath].body, revision: rev } }),
    ["POST " + passwordPath]: (r) => {
      expect(JSON.parse(r.body!)).toEqual({
        current_password: "old-test",
        new_password: "never-render",
        expected_revision: 3,
      })
      return { body: { success: true, password_enabled: true, revision: ++rev } }
    },
  })
  await app.waitFor("text:完整摘要")
  await app.press("id:system-access")
  await app.waitFor("id:access-password")
  await app.press("id:access-password")
  await app.type("id:catalog-field-current", "old-test")
  await app.type("id:catalog-field-password", "never-render")
  await app.type("id:catalog-field-repeat", "never-render")
  await app.press("id:confirm")
  expect(app.texts().join().includes("never-render")).toBe(false)
  expect(rev).toBe(3)
  await app.press("id:confirm")
  await app.waitFor("text:访问密码已更新，如连接失效请重新验证。")
})
test("Tailscale opens only HTTPS destinations matching the action and rechecks the network before enabling", async () => {
  expect(trustedLink("https://login.tailscale.com/path", true)).toBe("https://login.tailscale.com/path")
  expect(trustedLink("https://login.tailscale.com.example.org/path", true)).toBe(undefined)
  expect(trustedLink("https://node.example.ts.net:8443/")).toBe("https://node.example.ts.net:8443/")
  expect(trustedLink("https://node.example.ts.net/?secret=foo")).toBe(undefined)
  let switched = false
  const app = await openTab("system", {
    ...accessFixture,
    [tailPath]: () => ({ body: { state: "ready", enabled: false, tailnet: switched ? "another" : "demo" } }),
  })
  await app.waitFor("text:完整摘要")
  await app.press("id:system-access")
  await app.waitFor("id:tailscale-enable")
  await app.press("id:tailscale-enable")
  switched = true
  await app.press("id:confirm")
  await app.waitFor("id:access-result")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})
test("cleanup defaults to empty unpinned sessions and refreshes the owning session list", async () => {
  const app = await openTab("system", {
    ...accessFixture,
    ["POST " + base + "sessions/cleanup"]: (r) => {
      expect(JSON.parse(r.body!)).toEqual({ keep_pinned: true, mode: "empty" })
      return { body: { deleted_count: 1, deleted_session_ids: ["empty-session"] } }
    },
  })
  await app.waitFor("text:完整摘要")
  await app.press("id:session-cleanup")
  await app.press("id:confirm")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:列表刷新 1")
  await app.waitFor("text:已删除 1 个会话。")
})
test("tool availability uses the tools-skills section without echoing unrelated configuration", async () => {
  let disabled = ["legacy"]
  const app = await openTab("system", {
    [configPath]: () => ({
      body: { context_management: { strategy: "summary" }, tools: { disabled }, api_key: "never-render" },
    }),
    [base + "bamboo/tools"]: { body: { tools: ["Read"] } },
    ["PATCH " + base + "bamboo/config/sections/tools-skills"]: (r) => {
      const body = JSON.parse(r.body!)
      expect(body).toEqual({
        base: { tools: { disabled: ["legacy"] } },
        changes: { tools: { disabled: ["Read", "legacy"] } },
      })
      disabled = body.changes.tools.disabled
      return { body: {} }
    },
  })
  await app.waitFor("id:system-tools")
  await app.press("id:system-tools")
  await app.press("id:catalog-field-tool-0")
  await app.press("role:option[关闭]")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:更改已保存")
})
test("work execution settings validate before applying the one changed concurrency limit", async () => {
  let parallel = 3
  const seen: string[] = []
  const body = { features: { work_execution: { max_parallel: 6 } } }
  const app = await openTab("system", {
    [configPath]: () => ({
      body: {
        context_management: { strategy: "summary" },
        features: {
          ticket_mutation: true,
          ticket_dispatch: false,
          work_execution: { max_parallel: parallel, reasoning_effort: null },
        },
      },
    }),
    ["POST " + configPath + "/validate"]: (r) => {
      seen.push("validate")
      expect(JSON.parse(r.body!)).toEqual(body)
      return { body: { valid: true } }
    },
    ["POST " + configPath]: (r) => {
      seen.push("save")
      expect(JSON.parse(r.body!)).toEqual(body)
      parallel = 6
      return { body: {} }
    },
  })
  await app.waitFor("id:system-work")
  await app.press("id:system-work")
  await app.clear("id:catalog-field-parallel")
  await app.type("id:catalog-field-parallel", "6")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:更改已保存")
  expect(seen).toEqual(["validate", "save"])
})
test("unavailable MiniLM prevents enabling semantic recovery", async () => {
  const app = await openTab("system", {
    [configPath]: {
      body: {
        context_management: {
          strategy: "retrieval_window",
          retrieval_window: { adaptive_remaining_rounds: 3, semantic_recovery: false },
        },
      },
    },
    [base + "plugins/models/minilm"]: { body: { status: "missing", received_bytes: 0, total_bytes: 100 } },
  })
  await app.waitFor("id:system-retrieval")
  await app.press("id:system-retrieval")
  await app.press("id:catalog-field-semantic")
  await app.press("role:option[开启]")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("id:runtime-message")
  expect(app.requests().some((r) => r.method === "PATCH")).toBe(false)
})
test("usage, memory timeline and forwarding counters never include upstream errors or query parameters", async () => {
  const d = new Date(),
    end = d.toISOString().slice(0, 10)
  d.setUTCDate(d.getUTCDate() - 6)
  const date = "?start_date=" + d.toISOString().slice(0, 10) + "&end_date=" + end
  const app = await openTab("metrics", {
    [base + "metrics/usage-breakdown" + date]: {
      body: {
        core_tool_calls: 2,
        skill_load_calls: 1,
        mcp_calls: 0,
        top_skills: [{ skill_id: "native-ui", count: 1 }],
      },
    },
    [base + "metrics/forward/requests" + date + "&limit=50"]: {
      body: [
        {
          model: "test",
          endpoint: "/chat?token=never-render",
          error: "never-render",
          started_at: end + "T00:00:00Z",
          status_code: 500,
        },
      ],
    },
    [base + "metrics/memory/timeline?days=7&end_date=" + end]: {
      body: [{ label: "本周记忆", created_memories: 4, updated_memories: 1, total_memories: 17 }],
    },
  })
  await app.waitFor("text:native-ui")
  await app.waitFor("text:本周记忆")
  await app.press("id:metric-forward")
  await app.waitFor("id:metric-request-0")
  expect(app.texts().join().includes("never-render")).toBe(false)
})

test("localized variable filters and read-back keep the selected non-secret type", async () => {
  let saved = false
  const app = await openTab("env", {
    [env]: () => ({ body: { revision: saved ? 11 : 10, entries } }),
    ["POST " + env]: (request) => {
      const body = JSON.parse(request.body!)
      expect(body.secret).toBe(false)
      expect(body.value).toBe("never-render")
      saved = true
      return { body: { revision: 11, entries } }
    },
  })
  await app.waitFor("text:普通变量")
  await app.press("id:runtime-filter")
  await app.press("text:普通变量")
  await app.press("id:english")
  await app.waitFor("text:Plain variable")
  expect(app.shows("text:APP_TOKEN")).toBe(false)
  await app.press("id:runtime-edit-HTTP_PROXY")
  await app.type("id:runtime-value", "never-render")
  await app.press("id:confirm")
  await app.waitFor("text:Changes saved")
  expect(app.shows("text:Set")).toBe(true)
  expect(app.texts().join().includes("never-render")).toBe(false)
})
