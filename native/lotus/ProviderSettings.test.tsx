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
