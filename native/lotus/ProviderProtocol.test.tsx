import { expect, open, test, type OpenOptions } from "nsh/test"
import { blankProvider, providerEdit } from "./ProviderOperations"
import { parseSnapshot, SettingError, unconfirmed } from "./ProviderAPI"

const base = "http://127.0.0.1:19335"
const api = base + "/api/v1/"
const path = api + "bamboo/settings/provider-instances"
const legacy = "兼容模式（自动选择）"
const rules = "id:instance-responses"
const selector = "id:instance-protocol"
const provider = (id: string, mode?: string) => ({
  id,
  type: "openai",
  label: id,
  enabled: true,
  config: {
    api_key_configured: true,
    model: "alias",
    runtime_models: ["alias"],
    responses_only_models: ["ali*"],
    ...(mode ? { openai_wire_protocol: mode } : {}),
  },
})

async function setup(supported: boolean, mode?: string, ignoreWrite = false, locale = "zh-CN") {
  const instances = [provider("first", mode), provider("second")]
  const chat = { provider: "first", model: "alias" }
  const writes: { label?: string; config: Record<string, unknown> }[] = []
  const network: OpenOptions["network"] = {
    [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [], total: 0 } },
    [api + "bootstrap"]: {
      body: {
        schema_version: 1,
        api: { canonical_base_path: "/api/v1" },
        server: { product: "bamboo" },
        auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
        capabilities: supported ? ["providers.openai_wire_protocol.v1"] : [],
      },
    },
    [api + "execute/defaults"]: { body: chat },
    [base + "/v1/bamboo/provider-catalog"]: {
      body: {
        providers: instances.map(({ id }) => ({ id, display_name: id, enabled: true })),
        models: instances.map(({ id }) => ({ reference: { provider: id, model: "alias" } })),
      },
    },
    [path]: () => ({ body: { instances, default_provider_instance_id: "first", defaults: { chat } } }),
  }
  for (const item of instances) {
    network["PUT " + path + "/" + item.id] = (request) => {
      const patch = JSON.parse(request.body!)
      writes.push(patch)
      if (!ignoreWrite) {
        Object.assign(item.config, patch.config)
        if (patch.label) item.label = patch.label
      }
      return { body: item }
    }
  }
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1380,
    height: 1000,
    storage: { "lotus.backend": base, "lotus.preferences.v1": JSON.stringify({ locale }) },
    network,
  })
  await app.waitUntil(() => app.enabled("id:permission"))
  await app.press("id:settings")
  await app.waitFor("id:configure-model")
  await app.press("id:tab-providers")
  await app.waitFor("id:instance-edit-first")
  const edit = async (id: string) => {
    await app.press("id:instance-edit-" + id)
    await app.waitFor("id:instance-label")
  }
  const select = async (label: string) => {
    await app.press(selector)
    await app.press("role:option[" + label + "]")
  }
  const save = async () => {
    await app.press("id:confirm")
    await app.waitUntil(() => !app.shows("id:instance-label"))
  }
  const rename = async (label: string) => {
    await app.clear("id:instance-label")
    await app.type("id:instance-label", label)
    await save()
    expect(writes.at(-1)?.config).toEqual({})
  }
  const summary = (label: string) => app.texts().some((s) => s.startsWith("OpenAI · " + label))
  const readOnlyRules = async () => {
    expect(app.value(rules)).toBe("ali*")
    await app.type(rules, "ignored").catch(() => {})
    expect(app.value(rules)).toBe("ali*")
  }
  return { app, edit, select, save, rename, summary, readOnlyRules, writes }
}

test("English provider editor localizes model choices, protocol warnings and advanced settings", async () => {
  const { app, edit, select, save, writes } = await setup(true, undefined, false, "en-US")
  await edit("first")
  await app.waitFor("text:Edit provider")
  expect(app.shows("text:OpenAI API")).toBe(true)
  expect(app.shows("text:Available models")).toBe(true)
  expect(app.shows("text:Keep current key")).toBe(true)
  await app.press("id:instance-vision-0")
  await app.press("role:option[Supports Vision]")
  await select("Responses")
  await app.waitFor("text:Saved rules are inactive while an API is selected.")
  await app.press("id:instance-advanced")
  await app.waitFor("text:Request overrides")
  expect(app.shows("text:提供方预设")).toBe(false)
  await save()
  expect(writes.at(-1)?.config).toEqual({
    model_capabilities: { alias: { supports_vision: true } },
    openai_wire_protocol: "responses",
  })
  await app.press("id:instance-add")
  await app.waitFor("text:An API key is required to enable this instance.")
})

test("OpenAI protocol pins are per instance and saved rules stay inactive until Legacy is restored", async () => {
  const { app, edit, select, save, rename, summary, readOnlyRules, writes } = await setup(true)
  for (const [id, mode, name] of [
    ["first", "chat_completions", "Chat Completions"],
    ["second", "responses", "Responses"],
  ]) {
    await edit(id)
    expect(app.value(rules)).toBe("ali*")
    await select(name)
    await app.waitFor("text:已固定接口，以下规则暂不生效。")
    await readOnlyRules()
    await save()
    expect(writes.at(-1)).toEqual({
      base: { type: "openai", config: { openai_wire_protocol: null } },
      config: { openai_wire_protocol: mode },
    })
    expect(summary(name)).toBe(true)
    await edit(id)
    await rename(id + " updated")
  }
  expect(summary("Chat Completions")).toBe(true)
  expect(summary("Responses")).toBe(true)
  await edit("first")
  await readOnlyRules()
  await select(legacy)
  await app.waitFor("text:保存后将重新启用 Responses-only 规则和自动回退。")
  await save()
  expect(summary(legacy)).toBe(true)
  expect(writes.at(-1)).toEqual({
    base: { type: "openai", config: { openai_wire_protocol: "chat_completions" } },
    config: { openai_wire_protocol: "legacy" },
  })
})

for (const supported of [false, true]) {
  test("unconfirmed OpenAI protocol preserves the stored pin and rules, capability=" + supported, async () => {
    const { app, edit, save, rename, summary, readOnlyRules, writes } = await setup(
      supported,
      supported ? "future-protocol" : "chat_completions",
    )
    expect(summary("协议未确认")).toBe(true)
    expect(summary("Chat Completions")).toBe(false)
    await edit("first")
    expect(app.count(selector)).toBe(0)
    await app.waitFor("text:无法确认此 Host 实际使用的协议。已保存的规则仅供查看。")
    await readOnlyRules()
    await rename("older")
    expect(summary("协议未确认")).toBe(true)
    await edit("second")
    expect(app.count(selector)).toBe(supported ? 1 : 0)
    await app.clear(rules)
    await app.type(rules, "foo*, bar")
    await save()
    expect(writes.at(-1)?.config).toEqual({ responses_only_models: ["foo*", "bar"] })
  })
}

test("only OpenAI offers protocol selection when adding a new provider", async () => {
  const { app, select } = await setup(true)
  await app.press("id:instance-add")
  expect(app.count(selector)).toBe(0)
  await app.press("id:instance-type")
  await app.press("role:option[OpenAI]")
  await select("Responses")
  await app.press("id:instance-type")
  await app.press("role:option[Google Gemini]")
  expect(app.count(selector)).toBe(0)
  expect(app.count(rules)).toBe(0)
})

test("an ignored protocol update is never reported as saved", async () => {
  const { app, edit, select, writes } = await setup(true, undefined, true)
  await edit("first")
  await select("Responses")
  await app.press("id:confirm")
  await app.waitFor("text:" + unconfirmed)
  expect(app.count(selector)).toBe(1)
  expect(writes.length).toBe(1)
})

test("protocol patching requires a capability, preserves untouched legacy patterns and omits implicit defaults", () => {
  const pinned = provider("first", "responses")
  pinned.config.responses_only_models = ["old,rules", "with spaces"]
  const state = parseSnapshot({ instances: [pinned] })
  const item = state.instances[0]
  const draft = blankProvider(item)
  for (const patch of [{ protocol: "legacy" as const }, { responses: "changed" }]) {
    let rejected = false
    try {
      providerEdit(state, item, { ...draft, ...patch })
    } catch (error) {
      rejected = error instanceof SettingError
    }
    expect(rejected).toBe(true)
  }
  expect(providerEdit(state, item, { ...draft, label: "renamed" }).config).toEqual({})
  const fresh = { ...blankProvider(), type: "openai", enabled: false }
  expect(providerEdit(state, undefined, fresh, "", true).config).toEqual({ runtime_models: [] })
  expect(providerEdit(state, undefined, { ...fresh, protocol: "responses" }, "", true).config).toEqual({
    runtime_models: [],
    openai_wire_protocol: "responses",
  })
})
