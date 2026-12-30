import { localMagpieOrigin } from "../../src/services/config/magpieProtocol"
import { blankProvider, providerEdit } from "./ProviderOperations"
import { expect, open, test, type OpenOptions } from "nsh/test"
import { buildDefaultsEdit, conflict, parseSnapshot, SettingError } from "./ProviderAPI"
import { limitEdit, retryEdit, tokens } from "./ModelSettings"

const api = "http://127.0.0.1:19329/api/v1/"
const providers = api + "bamboo/settings/provider-instances"
const core = api + "bamboo/config/sections/core"
const limits = api + "bamboo/config/sections/model-limits"
const payload = {
  default_provider_instance_id: "local",
  instances: [
    {
      id: "local",
      type: "openai",
      label: "本地模型",
      enabled: true,
      config: { api_key: "do-not-display", runtime_models: ["alpha", "beta"], models: ["blocked"] },
    },
  ],
  defaults: { chat: { provider: "local", model: "alpha", reasoning_effort: "high" } },
}
const policy = {
  max_attempts: 3,
  total_budget_ms: 180000,
  base_delay_ms: 300,
  max_delay_ms: 6000,
  attempt_timeout_ms: 120000,
}
const fixture = async (tab: string, network: OpenOptions["network"], width = 740) => {
  const app = await open("./ProviderFixture.tsx", { network, width, height: 1140, platform: "macos" })
  await app.press("id:" + tab)
  return app
}
function invalid(action: () => unknown) {
  let rejected = false
  try {
    action()
  } catch (e) {
    rejected = e instanceof SettingError
  }
  expect(rejected).toBe(true)
}

test("only runtime models can be routed and the provider draft never contains credentials", () => {
  const state = parseSnapshot(payload)
  expect(JSON.stringify(state).includes("do-not-display")).toBe(false)
  expect(state.instances[0].models).toEqual(["alpha", "beta"])
  invalid(() =>
    buildDefaultsEdit(state, {
      ...state,
      routes: { ...state.routes, chat: { ...state.routes.chat, model: "blocked" } },
    }),
  )
  expect(buildDefaultsEdit(state, { ...state, ultra: true })).toEqual({ features: { chat_ultra_by_default: true } })
})

test("provider dropdown commits only the changed role then verifies a fresh snapshot", async () => {
  let updated = false
  const app = await fixture("providers", {
    [providers]: () => ({
      body: updated ? { ...payload, defaults: { chat: { ...payload.defaults.chat, model: "beta" } } } : payload,
    }),
    ["POST " + api + "bamboo/config"]: () => {
      updated = true
      return { body: {} }
    },
  })
  await app.waitFor("id:chat-model")
  expect(app.texts().join("").includes("do-not-display")).toBe(false)
  await app.press("id:chat-model")
  await app.waitFor("id:chat-model-search")
  await app.type("id:chat-model-search", "beta")
  await app.press("text:beta")
  await app.waitFor("text:edited-0")
  await app.press("id:provider-save")
  await app.waitFor("text:clean-1")
  const post = app.requests().filter((r) => r.method === "POST")
  expect(post.length).toBe(1)
  expect(JSON.parse(post[0].body!)).toEqual({ defaults: { chat: { ...payload.defaults.chat, model: "beta" } } })
})

test("a Host switch during a task edit keeps the new provider and writes only that task", async () => {
  const fast = { provider: "local", model: "alpha" }
  const next = { provider: "magpie-b", model: "new-chat" }
  let switched = false,
    updated = false
  const app = await fixture("providers", {
    [providers]: () => ({
      body: {
        ...payload,
        default_provider_instance_id: switched ? next.provider : "local",
        instances: switched
          ? [
              ...payload.instances,
              {
                ...payload.instances[0],
                id: next.provider,
                label: "Magpie B",
                config: { runtime_models: [next.model] },
              },
            ]
          : payload.instances,
        defaults: { chat: switched ? next : payload.defaults.chat, fast: updated ? { ...fast, model: "beta" } : fast },
      },
    }),
    ["POST " + api + "bamboo/config"]: () => {
      updated = true
      return { body: {} }
    },
  })
  await app.waitFor("id:provider-advanced")
  await app.press("id:provider-advanced")
  await app.press("id:fast-model")
  await app.waitFor("id:fast-model-search")
  await app.press("role:option[beta]")
  await app.waitFor("text:edited-0")
  switched = true
  await app.press("id:provider-save")
  await app.waitFor("text:clean-1")
  await app.waitFor("text:new-chat")
  const post = app.requests().filter((r) => r.method === "POST")
  expect(post.length).toBe(1)
  expect(JSON.parse(post[0].body!)).toEqual({ defaults: { fast: { ...fast, model: "beta" } } })
})

test("concurrent Chat edits fail closed with a preserved draft", async () => {
  let switched = false
  const app = await fixture("providers", {
    [providers]: () => ({
      body: switched
        ? { ...payload, defaults: { chat: { ...payload.defaults.chat, reasoning_effort: "low" } } }
        : payload,
    }),
  })
  await app.waitFor("id:chat-model")
  await app.press("id:chat-model")
  await app.waitFor("id:chat-model-search")
  await app.press("role:option[beta]")
  await app.waitFor("text:edited-0")
  switched = true
  await app.press("id:provider-save")
  await app.waitFor("text:" + conflict)
  expect(app.shows("text:edited-0")).toBe(true)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})

test("retry edits a single observed field and accepts only an acknowledged value", async () => {
  const app = await fixture("retry", {
    [core]: { body: { data: { llm_retry: policy } } },
    ["PATCH " + core]: { body: { data: { llm_retry: { ...policy, max_attempts: 4 } } } },
  })
  await app.waitFor("id:max_attempts")
  await app.clear("id:max_attempts")
  await app.type("id:max_attempts", "4")
  expect(app.value("id:max_attempts")).toBe("4")
  await app.press("id:provider-save")
  await app.waitFor("text:clean-1")
  expect(JSON.parse(app.requests().find((r) => r.method === "PATCH")!.body!)).toEqual({
    base: { llm_retry: { max_attempts: 3 } },
    changes: { llm_retry: { max_attempts: 4 } },
  })
})

test("limit conflict preserves draft, base and credentials boundary on narrow layout", async () => {
  const initial = [{ model_pattern: "alpha", max_context_tokens: 128000, max_output_tokens: null }]
  const app = await fixture(
    "model-limits",
    {
      [limits]: { body: { data: initial } },
      ["POST " + api + "bamboo/model-limits/effective"]: { body: { model_windows: [{ max_context_tokens: 128000 }] } },
      [api + "bamboo/model-limits/defaults"]: { body: { model_limits: [] } },
      [providers]: { body: payload },
      ["PATCH " + limits]: { status: 409 },
    },
    380,
  )
  await app.waitFor("id:margin-0")
  await app.waitFor("text:实际容量 128K")
  const context = app.layout("id:context-0")!
  const output = app.layout("id:output-0")!
  expect(context.y + context.height <= output.y && context.width > 300).toBe(true)
  await app.type("id:margin-0", "2K")
  await app.press("id:provider-save")
  await app.waitFor("text:" + conflict)
  expect(app.value("id:margin-0")).toBe("2K")
  expect(app.shows("text:edited-0")).toBe(true)
  expect(JSON.parse(app.requests().find((r) => r.method === "PATCH")!.body!)).toEqual({
    base: initial,
    changes: [{ ...initial[0], safety_margin: 2000 }],
  })
})

test("validate all units, duplicates, overflow, retry ranges and new policy base", () => {
  expect(tokens("1.5M")).toBe(1500000)
  expect(tokens("1,000")).toBe(1000)
  expect(tokens("9000M")).toBe(null)
  const row = { id: 0, pattern: "alpha", context: "16K", output: "", margin: "0" }
  invalid(() => limitEdit([row, { ...row, pattern: "ALPHA" }], false))
  invalid(() => limitEdit([{ ...row, output: "32K" }], false))
  invalid(() => limitEdit([{ ...row, output: "unlimited" }], false))
  invalid(() => limitEdit([{ ...row, margin: "16K" }], false))
  const draft = {
    max_attempts: "3",
    total_budget_ms: "180000",
    base_delay_ms: "300",
    max_delay_ms: "6000",
    attempt_timeout_ms: "120000",
  }
  const initial = { custom: false, draft }
  invalid(() => retryEdit(initial, { ...draft, base_delay_ms: "6001" }))
  invalid(() => retryEdit(initial, { ...draft, max_attempts: "13" }))
  expect(retryEdit(initial, draft)).toEqual({ base: { llm_retry: null }, changes: { llm_retry: policy } })
})

test("a newer server snapshot cancels a pending provider write without clobbering edits", async () => {
  let reads = 0
  const app = await fixture("providers", {
    [providers]: () => ({ body: ++reads === 1 ? payload : { ...payload, features: { chat_ultra_by_default: true } } }),
  })
  await app.waitFor("id:chat-model")
  const model = app.layout("id:chat-model")!
  const effort = app.layout("id:chat-effort")!
  expect(model.x + model.width <= effort.x && effort.x + effort.width <= 740).toBe(true)
  await app.press("id:chat-model")
  await app.press("text:beta")
  await app.press("id:provider-save")
  await app.waitFor("text:" + conflict)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(0)
  expect(app.shows("text:edited-0")).toBe(true)
})

test("changing tabs unmounts provider preflight before it can submit", async () => {
  let reads = 0
  const app = await fixture("providers", {
    [providers]: () => ({ body: payload, delay: ++reads === 1 ? 0 : 250 }),
    [core]: { body: { data: {}, status: "missing" } },
    [api + "execute/defaults"]: { body: { upstream_retry: policy } },
  })
  await app.waitFor("id:chat-model")
  await app.press("id:chat-model")
  await app.press("text:beta")
  await app.press("id:provider-save")
  await app.press("id:retry")
  await app.waitFor("id:retry-advanced")
  await app.wait(360)
  expect(app.shows("text:clean-0")).toBe(true)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(0)
  expect(app.shows("id:chat-model")).toBe(false)
})

test("rename modal sends a field precondition without provider credentials", async () => {
  let renamed = false
  const app = await fixture("providers", {
    [providers]: () => ({
      body: renamed ? { ...payload, instances: [{ ...payload.instances[0], label: "renamed" }] } : payload,
    }),
    ["PUT " + providers + "/local"]: () => {
      renamed = true
      return { body: {} }
    },
  })
  await app.waitFor("id:rename-local")
  await app.press("id:rename-local")
  await app.waitFor("id:provider-name")
  await app.clear("id:provider-name")
  await app.type("id:provider-name", "renamed")
  await app.press("id:confirm")
  await app.waitFor("text:clean-1")
  expect(JSON.parse(app.requests().find((r) => r.method === "PUT")!.body!)).toEqual({
    label: "renamed",
    config: {},
    base: { label: "本地模型", type: "openai", config: {} },
  })
})

test("model selection does not silently admit retired providers or auto-clear active preferences", () => {
  const state = parseSnapshot({ ...payload, instances: [...payload.instances, { type: "copilot", id: "old" }] })
  expect(state.instances.length).toBe(1)
  invalid(() =>
    buildDefaultsEdit(state, {
      ...state,
      routes: { ...state.routes, chat: { provider: "", model: "", effort: "auto" } },
    }),
  )
  const chat = { ...state.routes.chat, effort: "auto" as const }
  expect(buildDefaultsEdit(state, { ...state, routes: { ...state.routes, chat } })).toEqual({
    defaults: { chat: { provider: "local", model: "alpha", reasoning_effort: null } },
  })
})

test("editable limit dropdown commits only a chosen custom value and drops a cancelled query", async () => {
  const app = await fixture(
    "model-limits",
    {
      [limits]: { body: { data: [] } },
      [api + "bamboo/model-limits/defaults"]: { body: { model_limits: [] } },
      [providers]: { body: payload },
    },
    425,
  )
  await app.waitFor("id:limit-add")
  await app.press("id:limit-add")
  await app.press("id:pattern-0")
  await app.waitFor("id:pattern-0-search")
  await app.type("id:pattern-0-search", "custom-xxx")
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.shows("id:pattern-0-search"))
  expect(app.shows("text:custom-xxx")).toBe(false)
  await app.press("id:pattern-0")
  await app.waitFor("id:pattern-0-search")
  expect(app.value("id:pattern-0-search")).toBe("")
  await app.type("id:pattern-0-search", "local-only")
  await app.waitFor("role:option[local-only]")
  await app.keyboard.press("enter")
  await app.waitUntil(() => !app.shows("id:pattern-0-search"))
  expect(app.shows("text:local-only")).toBe(true)
  expect(app.requests().some((r) => r.method === "PATCH")).toBe(false)
})

test("guarded dismissal returns to the provider draft and wipes it only when cancelled", async () => {
  const state = { ...payload, provider_create_operation_v1: true, provider_credential_actions_v1: true }
  const app = await fixture("providers", { [providers]: { body: state } })
  await app.waitFor("id:instance-add")
  await app.press("id:instance-add")
  await app.waitFor("id:instance-label")
  await app.type("id:instance-label", "Fixture")
  await app.type("id:instance-key", "test-only")
  for (const way of ["escape", "backdrop"]) {
    await app.press("id:confirm")
    await app.waitFor("text:确认连接设置")
    if (way === "escape") await app.keyboard.press("escape")
    else await app.press("id:dismiss", { position: { x: 5, y: 6 } })
    await app.waitFor("id:instance-label")
    expect(app.value("id:instance-label")).toBe("Fixture")
    expect(app.texts().join("").includes("test-only")).toBe(false)
  }
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.count("id:modal"))
  await app.press("id:instance-add")
  await app.waitFor("id:instance-label")
  expect(app.value("id:instance-label")).toBe("")
  expect(app.value("id:instance-key")).toBe("")
  expect(app.requests().filter((r) => r.method === "POST")).toEqual([])
})

test("masked key and idempotent provider creation are confirmed from the fresh inventory", async () => {
  let created = false
  const state = { ...payload, provider_create_operation_v1: true, provider_credential_actions_v1: true }
  const next = {
    id: "second",
    label: "Fixture",
    type: "anthropic",
    enabled: true,
    config: { api_key_configured: true, runtime_models: [] },
  }
  const app = await fixture("providers", {
    [providers]: () => ({ body: created ? { ...state, instances: [...state.instances, next] } : state }),
    ["POST " + providers]: (request) => {
      const data = JSON.parse(request.body!)
      expect(typeof data.operation_id).toBe("string")
      expect(data.config).toEqual({ runtime_models: [], credential_change: { action: "replace", value: "test-only" } })
      created = true
      return { body: next }
    },
  })
  await app.waitFor("id:instance-add")
  await app.press("id:instance-add")
  await app.waitFor("id:instance-label")
  await app.type("id:instance-label", "Fixture")
  await app.type("id:instance-key", "test-only")
  await app.press("id:confirm")
  await app.waitFor("text:确认连接设置")
  expect(app.texts().join("").includes("test-only")).toBe(false)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:clean-1")
  await app.waitFor("id:instance-edit-second")
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})

test("model discovery and validation target saved settings and admission is explicit", async () => {
  let changed = false
  const old = payload.instances[0]
  const app = await fixture("providers", {
    [providers]: () => ({
      body: {
        ...payload,
        instances: [
          {
            ...old,
            config: {
              api_key_configured: true,
              runtime_models: changed ? ["alpha", "beta", "delta"] : ["alpha", "beta"],
            },
          },
        ],
      },
    }),
    ["POST " + api + "bamboo/provider-catalog/fetch-models"]: ({ body }) => {
      expect(JSON.parse(body!)).toEqual({ provider: "local" })
      return {
        body: {
          fetched: [
            {
              provider: "local",
              models: [
                { reference: { provider: "local", model: "delta" } },
                { reference: { provider: "other", model: "not-local" } },
              ],
            },
          ],
        },
      }
    },
    ["POST " + providers + "/local/probe"]: { body: { status: "ready" } },
    ["PUT " + providers + "/local"]: ({ body }) => {
      expect(JSON.parse(body!)).toEqual({
        base: { type: "openai", config: { runtime_models: ["alpha", "beta"] } },
        config: { runtime_models: ["alpha", "beta", "delta"] },
      })
      changed = true
      return { body: old }
    },
  })
  await app.waitFor("id:instance-edit-local")
  await app.press("id:instance-edit-local")
  await app.waitFor("id:instance-discover")
  await app.press("id:instance-verify-0")
  await app.waitFor("text:模型验证通过")
  await app.press("id:instance-discover")
  await app.waitFor("text:发现 1 个候选模型，请在下方选择要启用的模型。")
  await app.press("id:instance-admit")
  await app.waitFor("role:option[delta]")
  expect(app.shows("role:option[not-local]")).toBe(false)
  await app.press("role:option[delta]")
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(0)
  await app.press("id:confirm")
  await app.waitFor("text:clean-1")
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(1)
})

test("provider removal protects references and confirms an explicit delete", async () => {
  let removed = false
  const extra = { id: "spare", label: "测试", type: "gemini", enabled: false, config: {} }
  const app = await fixture("providers", {
    [providers]: () => ({ body: removed ? payload : { ...payload, instances: [...payload.instances, extra] } }),
    ["DELETE " + providers + "/spare"]: () => {
      removed = true
      return { body: { success: true, deleted: "spare" } }
    },
  })
  await app.waitFor("id:instance-delete-local")
  expect(app.enabled("id:instance-delete-local")).toBe(false)
  await app.press("id:instance-delete-spare")
  await app.waitFor("id:confirm")
  await app.press("id:cancel")
  expect(app.requests().some((r) => r.method === "DELETE")).toBe(false)
  await app.press("id:instance-delete-spare")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:clean-1")
  expect(app.shows("id:instance-delete-spare")).toBe(false)
})

test("credential replacement pins the observed endpoint and never moves a stored key implicitly", () => {
  const first = payload.instances[0]
  const state = parseSnapshot({
    ...payload,
    provider_credential_actions_v1: true,
    instances: [
      { ...first, config: { ...first.config, api_key_configured: true, base_url: "https://example.org/v1" } },
    ],
  })
  const item = state.instances[0],
    draft = blankProvider(item)
  invalid(() => providerEdit(state, item, { ...draft, endpoint: "https://other.example.org/v1" }))
  invalid(() => providerEdit(state, item, { ...draft, key: "****" }))
  invalid(() => providerEdit(state, item, { ...draft, clear: true }))
  invalid(() => providerEdit(state, item, { ...draft, models: ["beta"] }))
  expect(providerEdit(state, item, { ...draft, key: "mock-replacement" })).toEqual({
    base: { type: "openai", config: { base_url: "https://example.org/v1" } },
    config: { base_url: "https://example.org/v1", credential_change: { action: "replace", value: "mock-replacement" } },
  })
})

test("vision support patches the chosen model only and preserves siblings in the observed field base", async () => {
  const first = payload.instances[0]
  let changed = false
  const current = { alpha: { supports_vision: true, note: "kept" }, beta: { supports_vision: null } }
  const app = await fixture("providers", {
    [providers]: () => ({
      body: {
        ...payload,
        instances: [
          {
            ...first,
            config: {
              ...first.config,
              api_key_configured: true,
              model_capabilities: changed ? { ...current, beta: { supports_vision: false } } : current,
            },
          },
        ],
      },
    }),
    ["PUT " + providers + "/local"]: (r) => {
      expect(JSON.parse(r.body!)).toEqual({
        base: { type: "openai", config: { model_capabilities: current } },
        config: { model_capabilities: { beta: { supports_vision: false } } },
      })
      changed = true
      return { body: first }
    },
  })
  await app.waitFor("id:instance-edit-local")
  await app.press("id:instance-edit-local")
  await app.press("id:instance-vision-1")
  await app.press("role:option[不支持视觉]")
  await app.press("id:confirm")
  await app.waitFor("text:clean-1")
})
test("a preset suggests models without silently granting runtime model access", async () => {
  const app = await fixture("providers", { [providers]: { body: payload } })
  await app.waitFor("id:instance-add")
  await app.press("id:instance-add")
  await app.press("id:instance-preset")
  await app.press("role:option[DeepSeek]")
  await app.press("id:instance-admit")
  await app.waitFor("role:option[deepseek-reasoner]")
  expect(app.shows("id:instance-remove-0")).toBe(false)
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
})
test("masked provider JSON keeps exact punctuation through confirmation and never renders its contents", async () => {
  const item = payload.instances[0]
  const overrides = { common: { headers: { "X-Example": "don't--alter" } } }
  let changed = false
  const app = await fixture("providers", {
    [providers]: () => {
      const config = { ...item.config, api_key_configured: true, ...(changed ? { request_overrides: overrides } : {}) }
      return { body: { ...payload, instances: [{ ...item, config }] } }
    },
    ["PUT " + providers + "/local"]: (request) => {
      expect(JSON.parse(request.body!).config.request_overrides).toEqual(overrides)
      changed = true
      return { body: item }
    },
  })
  await app.waitFor("id:instance-edit-local")
  await app.press("id:instance-edit-local")
  await app.press("id:instance-advanced")
  await app.press("id:instance-overrides")
  await app.press("role:option[设置 JSON]")
  await app.type("id:instance-overrides-json", JSON.stringify(overrides))
  expect(app.texts().join("").includes("X-Example")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:确认连接设置")
  expect(app.texts().join("").includes("X-Example")).toBe(false)
  expect(changed).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:clean-1")
  expect(changed).toBe(true)
})

test("request overrides remain write-only, provider experiments require support and origin changes are guarded", () => {
  const first = payload.instances[0]
  const state = parseSnapshot({
    ...payload,
    instances: [
      {
        ...first,
        experiments: { litellm_wire_types: false },
        config: {
          ...first.config,
          api_key_configured: true,
          base_url: "https://first.example",
          request_overrides: { common: { headers: { Authorization: "never-render" } } },
        },
      },
    ],
  })
  const item = state.instances[0],
    draft = blankProvider(item)
  expect(JSON.stringify(state).includes("never-render")).toBe(false)
  expect(JSON.stringify(draft).includes("never-render")).toBe(false)
  invalid(() => providerEdit(state, item, { ...draft, key: "new-key", endpoint: "https://second.example" }))
  invalid(() => providerEdit(state, item, { ...draft, overrideMode: "replace", overrides: "not json" }))
  const replacement = {
    ...draft,
    overrideMode: "replace" as const,
    overrides: JSON.stringify({ common: { headers: { "X-Service": "${TEST_HEADER}" } } }),
  }
  const patch = providerEdit(state, item, replacement)
  if (!("base" in patch)) throw Error("expected a provider patch")
  expect(patch.config.base_url).toBe("https://first.example")
  expect(patch.base.config.base_url).toBe("https://first.example")
  invalid(() => providerEdit(state, { ...item, hiddenOrigin: true }, { ...replacement, endpoint: "" }))
  expect(providerEdit(state, item, { ...draft, liteLLM: true })).toEqual({
    base: { type: "openai", config: { litellm_wire_types: null } },
    config: { litellm_wire_types: true },
  })
})

const handoff = api + "bamboo/settings/magpie/handoff"
const reviewed = {
  host_incarnation: "opaque-host",
  provider_revision: 42,
  available: true,
  model: "alpha",
  gateway: "http://127.0.0.1:18400",
  native_protocols: ["responses"],
  handoff_digest: "a".repeat(64),
  api_key: "never-show",
}

test("Magpie gates settings on loopback and rejects gateway lookalikes", () => {
  expect(localMagpieOrigin("http://localhost:8989", true)).toBe(true)
  expect(localMagpieOrigin("http://[::1]:8989", true)).toBe(true)
  expect(localMagpieOrigin("http://127.evil.example:8989", true)).toBe(false)
  expect(localMagpieOrigin("https://127.0.0.1@somewhere.com", true)).toBe(false)
  expect(localMagpieOrigin("https://192.168.0.5:8443", true)).toBe(false)
})

test("Magpie translation, cap and default binding need separate consent and one confirmed write", async () => {
  const app = await fixture("providers", {
    [providers]: { body: payload },
    [handoff]: { body: reviewed },
    ["POST " + handoff + "/apply"]: { body: { revision: 43, provider_instance_id: "local", chat_binding: "bound" } },
  })
  await app.waitFor("id:magpie-review")
  expect(app.requests().length).toBe(1)
  await app.press("id:magpie-review")
  await app.waitFor("id:magpie-protocol")
  await app.press("id:magpie-protocol")
  await app.press("text:Anthropic Messages（需转换）")
  await app.waitFor("id:magpie-cap")
  expect(app.enabled("id:magpie-apply")).toBe(false)
  await app.type("id:magpie-cap", "4096")
  expect(app.enabled("id:magpie-apply")).toBe(false)
  await app.press("id:magpie-translate")
  await app.press("id:magpie-chat")
  await app.press("id:magpie-apply")
  await app.waitFor("id:confirm")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  expect(app.texts().join("").includes("never-show")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:clean-1")
  const posts = app.requests().filter((r) => r.method === "POST")
  expect(posts.length).toBe(1)
  expect(JSON.parse(posts[0].body!)).toEqual({
    host_incarnation: reviewed.host_incarnation,
    expected_revision: 42,
    handoff_digest: reviewed.handoff_digest,
    protocol: "anthropic",
    max_output_tokens: 4096,
    use_for_chat: true,
    allow_translation: true,
  })
})

test("Magpie can disconnect an old binding even without a current selection", async () => {
  const app = await fixture("providers", {
    [providers]: { body: payload },
    [handoff]: { body: { ...reviewed, available: false, active_provider_instance_id: "old" } },
    ["POST " + handoff + "/disconnect"]: {
      body: { revision: 43, provider_instance_id: "old", chat_binding: "restored" },
    },
  })
  await app.waitFor("id:magpie-review")
  await app.press("id:magpie-review")
  await app.waitFor("id:magpie-disconnect")
  await app.press("id:magpie-disconnect")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:clean-1")
  expect(JSON.parse(app.requests().find((r) => r.method === "POST")!.body!)).toEqual({
    host_incarnation: reviewed.host_incarnation,
    expected_revision: 42,
    provider_instance_id: "old",
  })
})

test("Magpie follows only after the default is confirmed on a capable Host", async () => {
  const app = await fixture("providers", {
    [providers]: { body: payload },
    [handoff]: { body: { ...reviewed, follow_supported: true, following: false } },
    ["POST " + handoff + "/apply"]: { body: { revision: 43, provider_instance_id: "local", chat_binding: "bound" } },
  })
  await app.waitFor("id:magpie-review")
  await app.press("id:magpie-review")
  await app.waitFor("id:magpie-chat")
  await app.press("id:magpie-chat")
  expect(app.texts().join("").includes("已有会话保留原模型")).toBe(true)
  await app.press("id:magpie-apply")
  await app.waitFor("id:confirm")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  await app.press("id:confirm")
  await app.waitFor("text:clean-1")
  const posts = app.requests().filter((r) => r.method === "POST")
  expect(posts.length).toBe(1)
  expect(JSON.parse(posts[0].body!)).toEqual({
    host_incarnation: reviewed.host_incarnation,
    expected_revision: 42,
    handoff_digest: reviewed.handoff_digest,
    protocol: "responses",
    use_for_chat: true,
    follow_model: true,
    allow_translation: false,
  })
})

test("a pending Magpie switch has no second apply and still permits stopping", async () => {
  const app = await fixture("providers", {
    [providers]: { body: payload },
    [handoff]: {
      body: {
        ...reviewed,
        active_provider_instance_id: "local",
        follow_supported: true,
        following: true,
        follow_pending: true,
      },
    },
  })
  await app.waitFor("id:magpie-review")
  await app.press("id:magpie-review")
  await app.waitFor("id:magpie-disconnect")
  expect(app.shows("id:magpie-apply")).toBe(false)
  expect(app.texts().join("").includes("正在检查 Magpie")).toBe(true)
  await app.press("id:magpie-disconnect")
  await app.waitFor("id:confirm")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})

test("Magpie revision conflicts consume the approval without retrying or showing diagnostics", async () => {
  const app = await fixture("providers", {
    [providers]: { body: payload },
    [handoff]: { body: reviewed },
    ["POST " + handoff + "/apply"]: { status: 409, body: { error: "never-show" } },
  })
  await app.waitFor("id:magpie-review")
  await app.press("id:magpie-review")
  await app.waitFor("id:magpie-apply")
  await app.press("id:magpie-apply")
  await app.press("id:confirm")
  await app.waitFor("id:settings-error")
  expect(app.texts().join("").includes("never-show")).toBe(false)
  expect(app.texts().join("").includes("重新核对")).toBe(true)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})

for (const probe of ["ready", "authentication_failed", "stale"]) {
  test("first model probes explicitly, then saves and returns only after verification: " + probe, async () => {
    const initial = {
      instances: [{ ...payload.instances[0], config: { runtime_models: ["alpha"] } }],
    }
    const selected = {
      ...initial,
      defaults: { chat: { provider: "local", model: "alpha" } },
      default_provider_instance_id: "local",
    }
    let current: typeof initial = initial
    const app = await fixture("providers", {
      [providers]: () => ({ body: current }),
      [api + "bamboo/setup/status"]: { body: { model_setup_in_app: true } },
      ["POST " + providers + "/local/probe"]: (req) => {
        expect(JSON.parse(req.body!)).toEqual({ model: "alpha" })
        if (probe === "stale") current = selected
        return { body: { status: probe === "stale" ? "ready" : probe, message: "secret-response" } }
      },
      ["POST " + api + "bamboo/config"]: () => {
        current = selected
        return { body: {} }
      },
    })
    await app.waitFor("id:first-model-hint")
    expect(app.requests().filter((r) => r.method === "POST").length).toBe(0)
    expect(app.enabled("id:provider-save")).toBe(true)
    await app.press("id:provider-save")
    await app.waitFor(probe === "ready" ? "text:model-ready" : "id:settings-error")
    expect(
      app
        .requests()
        .filter((r) => r.method === "POST")
        .map((r) => r.url),
    ).toEqual([providers + "/local/probe", ...(probe === "ready" ? [api + "bamboo/config"] : [])])
    expect(app.texts().join("").includes("secret-response")).toBe(false)
    expect(app.count("text:model-ready")).toBe(probe === "ready" ? 1 : 0)
  })
}

test("retry labels, hints and validation follow the locale without losing a draft", async () => {
  const app = await open("./ProviderFixture.tsx", {
    width: 740,
    height: 1140,
    platform: "macos",
    storage: { "lotus.preferences.v1": JSON.stringify({ locale: "en-US" }) },
    network: { [core]: { body: { data: { llm_retry: policy }, status: "healthy" } } },
  })
  await app.press("id:retry")
  await app.waitFor("text:Max attempts")
  await app.waitFor("text:Total attempts including the first, 1–12. 1 disables retrying.")
  await app.clear("id:max_attempts")
  await app.type("id:max_attempts", "13")
  await app.press("id:provider-french")
  await app.waitFor("text:Nombre maximal de tentatives")
  expect(app.value("id:max_attempts")).toBe("13")
  await app.press("id:provider-save")
  await app.waitFor("text:Nombre maximal de tentatives doit être un entier dans la plage 1–12.")
  expect(app.requests().every((r) => r.method === "GET")).toBe(true)
})
