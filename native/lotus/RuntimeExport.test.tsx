import { test, open, expect, type OpenOptions } from "nsh/test"

const base = "http://127.0.0.1:19321/api/v1/bamboo/"
const env = base + "env-vars"
const providerPath = base + "settings/provider-instances"
const health = base + "config/live-health"
function versions(providers = 1, credentials = 3) {
  return {
    body: {
      application: {
        sections: {
          providers: { revision: providers, status: "healthy" },
          credentials: { revision: credentials, status: "healthy" },
        },
      },
    },
  }
}
const sharing = base + "config/share/"
const exporting = "POST " + sharing + "export",
  previewing = "POST " + sharing + "preview"
const origin = "https://api.example"
const instance = {
  id: "main",
  type: "openai",
  label: "示例",
  enabled: true,
  config: { base_url: origin + "/private-path", api_key_configured: true, api_key: "must-not-render-key" },
}
const instances = {
  instances: [
    instance,
    {
      ...instance,
      id: "another",
      label: "无密钥",
      config: { api_key_configured: false, base_url: origin + "?key=must-not-render" },
    },
  ],
  default_provider_instance_id: instance.id,
  retired_provider_aliases: ["old"],
  defaults: {
    chat: { provider: "openai", model: "alpha" },
    task_summary: { provider: "main", model: "summary" },
    fast: { provider: "old", model: "hidden" },
    work_review: { provider: "main", model: "review" },
    subagent_models: { designer: { provider: "openai", model: "illustrate" } },
  },
}
const entries = [
  {
    name: "API_KEY",
    secret: true,
    has_value: true,
    value: "must-not-render-key",
    description: "must-not-render-label",
  },
  { name: "MODE", secret: false, has_value: true, value: "must-not-render-value" },
  { name: "UNSET", secret: true, has_value: false },
]
const meta = {
  preview_token: "opaque",
  expected_revisions: { providers: 1, env: 2, credentials: 3 },
  apply_blocked: false,
}
const provider = {
  id: "main",
  label: "示例",
  provider_type: "openai",
  has_api_key: true,
  has_base_url: true,
  source_origin: origin,
  target_origin: origin,
  conflict: true,
  replace_allowed: true,
  credential_origin_risk: false,
  retains_existing_api_key: false,
}
const content = {
  contains_secrets: true,
  providers: [provider],
  scenarios: [{ scenario: "chat", provider: "main", model: "alpha", conflict: true }],
  subagent_models: [{ name: "designer", provider: "main", model: "illustrate", conflict: true }],
  env: [
    { name: "API_KEY", secret: true, has_value: false, conflict: true },
    { name: "MODE", secret: false, has_value: true, conflict: true },
  ],
}
const passphrase = "must-not-render-pass"
const share_string = "BAMBOO-SHARE:1:must-not-render"
const untouched = "test-clipboard"
type Network = Exclude<OpenOptions["network"], string | undefined | null>
async function start(network: Network = {}, width = 896) {
  const app = await open("./RuntimeFixture.tsx", {
    platform: "macos",
    width,
    height: 920,
    clipboard: untouched,
    network: {
      [providerPath]: { body: instances },
      [health]: versions(),
      [env]: { body: { revision: 2, entries } },
      [exporting]: { body: { share_string } },
      [previewing]: { body: { ...meta, preview: content } },
      ...network,
    },
  })
  await app.press("id:config-share")
  expect(app.requests().length).toBe(0)
  await app.press("id:owner")
  await app.waitFor("id:runtime-provider:main")
  return app
}
type App = Awaited<ReturnType<typeof start>>
function privateScreen(app: App) {
  expect(app.texts().join("").includes("must-not-render")).toBe(false)
  expect(app.texts().join("").includes("private-path")).toBe(false)
}
async function pick(app: App) {
  await app.press("id:runtime-scenario:chat")
  await app.press("id:runtime-agent:designer")
  await app.press("id:runtime-env:MODE")
  await app.press("id:runtime-env:API_KEY")
  await app.press("id:runtime-copy")
  await app.waitFor("id:export-secrets")
}
async function sensitive(app: App) {
  await pick(app)
  await app.press("id:export-address-main")
  await app.press("id:export-secrets")
  await app.press("id:confirm")
  await app.press("id:export-key-main")
  await app.press("id:export-value-MODE")
  await app.type("id:export-pass", passphrase)
  await app.type("id:export-repeat", passphrase)
  await app.press("id:confirm")
  privateScreen(app)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  await app.press("id:confirm")
}
test("native export verifies scoped fields and server protection before explicit copy", async () => {
  const app = await start({}, 650)
  expect(app.shows("id:runtime-scenario:fast")).toBe(false)
  expect(app.shows("id:runtime-scenario:work_review")).toBe(false)
  await sensitive(app)
  await app.waitFor("text:分享码已核对")
  privateScreen(app)
  expect(app.clipboard()).toBe(untouched)
  const writes = app.requests().filter((r) => r.method === "POST")
  expect(writes.length).toBe(2)
  expect(JSON.parse(writes[0].body!)).toEqual({
    selection: {
      providers: ["main"],
      provider_base_urls: ["main"],
      provider_api_keys: ["main"],
      scenarios: ["chat"],
      subagent_models: ["designer"],
      env: { API_KEY: false, MODE: true },
    },
    include_secrets: true,
    passphrase,
  })
  expect(JSON.parse(writes[1].body!)).toEqual({ share_string, passphrase })
  await app.press("id:confirm")
  await app.waitUntil(() => app.clipboard() === share_string)
  privateScreen(app)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(2)
})
test("guarded dismissal leaves export locked until the user confirms and returns to the options", async () => {
  const app = await start()
  await pick(app)
  for (const way of ["backdrop", "escape"]) {
    await app.press("id:export-secrets")
    if (way === "escape") await app.keyboard.press("escape")
    else await app.press("id:dismiss", { position: { x: 5, y: 6 } })
    await app.waitFor("id:export-secrets")
    expect(app.enabled("id:export-key-main")).toBe(false)
    expect(app.value("id:export-pass")).toBe("")
  }
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.count("id:modal"))
  await app.press("id:runtime-copy")
  await app.waitFor("id:export-secrets")
  expect(app.enabled("id:export-key-main")).toBe(false)
  expect(app.clipboard()).toBe(untouched)
  expect(app.requests().filter((r) => r.method === "POST")).toEqual([])
})

test("unlocking requires confirmation and per-key opt-in; short and unmatched passphrases are refused", async () => {
  const app = await start()
  await app.press("id:runtime-provider:main")
  await app.press("id:runtime-provider:another")
  await app.press("id:runtime-env:UNSET")
  await app.press("id:runtime-copy")
  expect(app.shows("id:export-address-another")).toBe(false)
  expect(app.shows("id:export-key-another")).toBe(false)
  expect(app.enabled("id:export-key-main")).toBe(false)
  await app.press("id:export-secrets")
  await app.press("id:cancel")
  expect(app.enabled("id:export-key-main")).toBe(false)
  await app.press("id:export-secrets")
  await app.press("id:confirm")
  expect(app.enabled("id:export-value-UNSET")).toBe(false)
  await app.press("id:export-key-main")
  expect(app.enabled("id:confirm")).toBe(false)
  await app.type("id:export-pass", "short")
  await app.type("id:export-repeat", "short")
  expect(app.enabled("id:confirm")).toBe(false)
  await app.type("id:export-pass", passphrase)
  expect(app.enabled("id:confirm")).toBe(false)
  await app.press("id:export-secrets")
  expect(app.enabled("id:confirm")).toBe(true)
  expect(app.value("id:export-pass")).toBe("")
  expect(app.enabled("id:export-key-main")).toBe(false)
  await app.press("id:cancel")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  expect(app.clipboard()).toBe(untouched)
})
test("removing a provider clears dependent default routes and subagent choices", async () => {
  const app = await start()
  await app.press("id:runtime-scenario:task_summary")
  await app.press("id:runtime-agent:designer")
  expect(app.enabled("id:runtime-copy")).toBe(true)
  await app.press("id:runtime-provider:main")
  expect(app.enabled("id:runtime-copy")).toBe(false)
})
for (const [name, preview] of Object.entries({
  duplicate: { ...content, env: [...content.env, content.env[0]] },
  extraKey: { ...content, env: content.env.map((e) => ({ ...e, has_value: true })) },
  origin: {
    ...content,
    providers: [{ ...provider, source_origin: "https://other.test", target_origin: "https://other.test" }],
  },
  omitted: { ...content, providers: [{ ...provider, has_api_key: false }] },
  model: { ...content, scenarios: [{ ...content.scenarios[0], model: "wrong" }] },
  agent: { ...content, subagent_models: [] },
  metadata: { ...content, contains_secrets: false },
}))
  test("mismatched export never reaches clipboard: " + name, async () => {
    const app = await start({ [previewing]: { body: { ...meta, preview } } })
    await sensitive(app)
    await app.waitFor("id:export-error")
    expect(app.clipboard()).toBe(untouched)
    expect(app.value("id:export-pass")).toBe("")
    privateScreen(app)
    expect(app.requests().filter((r) => r.method === "POST").length).toBe(2)
  })
test("changed provider metadata blocks export before sending a passphrase", async () => {
  let reads = 0
  const app = await start({
    [providerPath]: () => ({
      body: reads++ ? { ...instances, instances: [{ ...instance, label: "changed" }] } : instances,
    }),
  })
  await sensitive(app)
  await app.waitFor("id:export-error")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  expect(app.clipboard()).toBe(untouched)
})
test("a changed path on the same origin blocks even an unprotected URL share", async () => {
  let reads = 0
  const app = await start({
    [providerPath]: () => ({
      body: reads++
        ? {
            ...instances,
            instances: [
              { ...instance, config: { ...instance.config, base_url: origin + "/must-not-render-token" } },
              instances.instances[1],
            ],
          }
        : instances,
    }),
  })
  await app.press("id:runtime-provider:main")
  await app.press("id:runtime-copy")
  await app.press("id:export-address-main")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("id:export-error")
  expect(reads).toBe(2)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  expect(app.clipboard()).toBe(untouched)
  privateScreen(app)
})
for (const section of ["providers", "credentials"] as const)
  for (const when of ["before", "after"]) {
    test(section + " revision is checked " + when + " export", async () => {
      let reads = 0
      const app = await start({
        [health]: () =>
          when === "before" && reads++ ? (section === "providers" ? versions(2) : versions(1, 4)) : versions(),
        [previewing]: {
          body: { ...meta, expected_revisions: { ...meta.expected_revisions, [section]: 4 }, preview: content },
        },
      })
      await sensitive(app)
      await app.waitFor("id:export-error")
      expect(app.requests().filter((r) => r.method === "POST").length).toBe(when === "before" ? 0 : 2)
      expect(app.clipboard()).toBe(untouched)
      privateScreen(app)
    })
  }
test("missing provider revisions block sensitive export", async () => {
  const app = await start({ [health]: { status: 403 } })
  await sensitive(app)
  await app.waitFor("id:export-error")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  expect(app.clipboard()).toBe(untouched)
})
test("cancelling a verified export drops the code and sensitive choices", async () => {
  const app = await start()
  await sensitive(app)
  await app.waitFor("text:分享码已核对")
  await app.press("id:cancel")
  await app.press("id:runtime-copy")
  expect(app.enabled("id:export-key-main")).toBe(false)
  expect(app.value("id:export-pass")).toBe("")
  expect(app.clipboard()).toBe(untouched)
})
for (const changed of ["before", "after"])
  test("environment revision is checked " + changed + " export", async () => {
    let reads = 0
    const app = await start({
      [env]: () => ({ body: { revision: changed === "before" && reads++ ? 3 : 2, entries } }),
      [previewing]: { body: { ...meta, expected_revisions: { ...meta.expected_revisions, env: 3 }, preview: content } },
    })
    await sensitive(app)
    await app.waitFor("id:export-error")
    expect(app.requests().filter((r) => r.method === "POST").length).toBe(changed === "before" ? 0 : 2)
    expect(app.clipboard()).toBe(untouched)
  })
test("optional protection is kept for names-only shares and requires separate copy", async () => {
  const app = await start({
    [previewing]: {
      body: {
        ...meta,
        preview: { providers: [], scenarios: [], subagent_models: [], env: [content.env[0]], contains_secrets: false },
      },
    },
  })
  await app.press("id:runtime-env:API_KEY")
  await app.press("id:runtime-copy")
  await app.type("id:export-pass", passphrase)
  await app.type("id:export-repeat", passphrase)
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:分享码已核对")
  const [sent, proof] = app
    .requests()
    .filter((r) => r.method === "POST")
    .map((r) => JSON.parse(r.body!))
  expect(sent.include_secrets).toBe(false)
  expect(sent.selection.env).toEqual({ API_KEY: false })
  expect(proof).toEqual({ share_string, passphrase })
  expect(app.clipboard()).toBe(untouched)
  await app.press("id:cancel")
  await app.press("id:env")
  await app.press("id:config-share")
  await app.waitFor("id:runtime-env:API_KEY")
  expect(app.enabled("id:runtime-copy")).toBe(false)
  expect(app.clipboard()).toBe(untouched)
})
test("a failed export never replays the POST or renders server diagnostics", async () => {
  const app = await start({ [exporting]: { status: 503, body: { error: passphrase } } })
  await sensitive(app)
  await app.waitFor("id:export-error")
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
  expect(app.clipboard()).toBe(untouched)
  privateScreen(app)
})
test("URL-only selection stays free of credentials and is not copied on generation", async () => {
  const app = await start({
    [previewing]: {
      body: {
        ...meta,
        preview: {
          providers: [{ ...provider, has_api_key: false, retains_existing_api_key: true }],
          scenarios: [],
          subagent_models: [],
          env: [],
          contains_secrets: false,
        },
      },
    },
  })
  await app.press("id:runtime-provider:main")
  await app.press("id:runtime-copy")
  await app.press("id:export-address-main")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:分享码已核对")
  const [request] = app
    .requests()
    .filter((r) => r.method === "POST")
    .map((r) => JSON.parse(r.body!))
  expect(request.selection.provider_base_urls).toEqual(["main"])
  expect(request.selection.provider_api_keys).toEqual([])
  expect(request.include_secrets).toBe(false)
  expect(Object.hasOwn(request, "passphrase")).toBe(false)
  expect(app.clipboard()).toBe(untouched)
  privateScreen(app)
})
test("even a non-secret environment value needs its own selection and a passphrase", async () => {
  const app = await start()
  await app.press("id:runtime-env:MODE")
  await app.press("id:runtime-copy")
  await app.press("id:export-secrets")
  await app.press("id:confirm")
  await app.press("id:export-value-MODE")
  expect(app.enabled("id:confirm")).toBe(false)
  await app.type("id:export-pass", "测试测试")
  await app.type("id:export-repeat", "测试测试")
  expect(app.enabled("id:confirm")).toBe(true)
  await app.press("id:confirm")
  await app.press("id:cancel")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  expect(app.clipboard()).toBe(untouched)
})
