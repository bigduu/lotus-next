import { expect, open, test, type App } from "nsh/test"
import { pressWhenReady } from "./settingsTestActions"
import { settingsScopes } from "../../src/solid/shell/settingsSections"
import { filterGroups, groups } from "./settingsCatalog"

const base = "http://127.0.0.1:19333"
const api = base + "/api/v1/"
const prefs = "lotus.preferences.v1"
const route = api + "bamboo/settings/provider-instances"
const predict = api + "chat/draft-completion"

async function start(
  width = 1180,
  owner = true,
  enabled = false,
  initialMode = "default",
  ultra = false,
  failReadback = false,
  magpie?: { model: string; following?: boolean; revision?: number; host?: string; pending?: boolean },
) {
  let mode = initialMode,
    revision = 1
  const policy = api + "bamboo/permission/default-session-mode"
  let model = "alpha"
  const app = await open("./App.tsx", {
    platform: "macos",
    width,
    height: width < 768 ? 370 : 980,
    storage: { "lotus.backend": base, [prefs]: JSON.stringify({ completion: enabled }) },
    network: {
      [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [], total: 0 } },
      [api + "execute/defaults"]: () => ({
        body: { provider: "local", model, default_session_permission_mode: mode },
      }),
      [base + "/v1/bamboo/provider-catalog"]: {
        body: {
          providers: [{ id: "local", enabled: true, display_name: "本地模型" }],
          models: ["alpha", "beta"].map((model) => ({ reference: { provider: "local", model } })),
        },
      },
      [api + "bamboo/settings/magpie/handoff"]: () => ({
        body: {
          host_incarnation: magpie?.host ?? "fixture",
          provider_revision: magpie?.revision ?? (magpie?.model === "alpha" ? 1 : 2),
          available: true,
          gateway: "http://127.0.0.1:18400",
          native_protocols: ["chat"],
          model: magpie?.model,
          handoff_digest: (magpie?.model === "alpha" ? "a" : "b").repeat(64),
          follow_supported: true,
          following: magpie?.following ?? true,
          follow_pending: magpie?.pending ?? false,
          reviewed: true,
          active_provider_instance_id: magpie?.following === false ? undefined : "local",
        },
      }),
      ["POST " + api + "bamboo/settings/magpie/handoff/disconnect"]: {
        body: { revision: 2, provider_instance_id: "local", chat_binding: "restored" },
      },
      ["POST " + api + "bamboo/settings/magpie/handoff/apply"]: {
        body: { revision: 2, provider_instance_id: "local", chat_binding: "not_requested" },
      },
      [api + "bootstrap"]: {
        body: {
          capabilities: magpie ? ["magpie.handoff.v1"] : [],
          schema_version: 1,
          api: { canonical_base_path: "/api/v1" },
          server: { product: "bamboo" },
          auth: {
            policy: "open",
            password_enabled: false,
            device_auth_enabled: false,
            request_state: owner ? "local_bypass" : "unauthenticated",
          },
        },
      },
      [route]: () => ({
        body: {
          default_provider_instance_id: "local",
          instances: [
            {
              id: "local",
              type: "openai",
              label: "本地模型",
              enabled: true,
              config: { runtime_models: ["alpha", "beta"] },
            },
          ],
          defaults: { chat: { provider: "local", model: magpie?.model ?? model } },
          features: { chat_ultra_by_default: ultra },
        },
      }),
      ["POST " + api + "bamboo/config"]: () => {
        model = "beta"
        return { body: {} }
      },
      [policy]: () => ({ body: { mode, revision } }),
      ["PUT " + policy]: (r) => {
        mode = JSON.parse(r.body!).mode
        revision++
        return { body: { mode, revision } }
      },
      [api + "bamboo/permission/ask-rules"]: () =>
        failReadback && revision > 1 ? { status: 500 } : { body: { rules: [], revision } },
      ["POST " + api + "chat"]: { status: 409 },
      ["POST " + predict]: { body: { suffix: "测试一下" } },
    },
  })
  await app.waitUntil(() => app.enabled("id:permission"))
  return app
}

async function openProviders(app: App) {
  await pressWhenReady(app, "id:show-settings")
  await app.waitFor("id:configure-model")
  await pressWhenReady(app, "id:tab-providers")
}

test("settings has one destination for each Lotus section, including search in simple mode", () => {
  expect(groups.flatMap((g) => g.tabs).sort()).toEqual(Object.keys(settingsScopes).sort())
  expect(
    filterGroups("", false)
      .flatMap((g) => g.tabs)
      .includes("masking"),
  ).toBe(false)
  expect(filterGroups("关键 词掩码", false).flatMap((g) => g.tabs)).toEqual(["masking"])
})

test("appearance, locale and palette follow settings back into a preserved draft", async () => {
  const app = await start()
  await app.type("id:message-input", "原来的草稿")
  await app.press("id:settings")
  await app.waitFor("id:configure-model")
  await app.press("id:appearance-dark")
  await app.press("id:accent-teal")
  await app.press("id:bubble-custom")
  await app.clear("id:bubble-hex")
  await app.type("id:bubble-hex", "#abcdef")
  await app.press("role:combobox[语言]")
  await app.waitFor("role:option[English]")
  expect(app.count("role:option")).toBe(6)
  await app.press("role:option[English]")
  await app.waitFor("text:General")
  expect(app.storage()["lotus.appearance"]).toBe("dark")
  await app.waitUntil(() => JSON.parse(app.storage()[prefs]).locale === "en-US")
  const state = JSON.parse(app.storage()[prefs])
  expect([state.accent, state.bubble, state.customBubble]).toEqual(["teal", "custom", "#abcdef"])
  await app.press("id:settings-back")
  await app.waitFor("text:New session")
  expect(app.value("id:message-input")).toBe("原来的草稿")
  await app.press("id:model-effort-picker")
  await app.waitFor("text:Levels")
})

test("fold, deep search and unlock advanced sections without loading private config for a non-owner", async () => {
  const app = await start(1180, false)
  await app.press("id:show-settings")
  await pressWhenReady(app, "id:settings-fold")
  await app.waitUntil(() => !app.shows("id:tab-general"))
  await app.press("id:mode-simple")
  await app.type("id:settings-search", "skills")
  await app.waitFor("id:tab-skills")
  await app.press("id:tab-skills")
  await app.waitFor("id:connect-from-tab")
  expect(JSON.parse(app.storage()[prefs]).advanced).toBe(true)
  await app.press("id:tab-mcp")
  await app.press("id:connect-from-tab")
  await app.waitFor("id:backend-url")
  expect(
    app.requests().some((r) => r.url.includes("/mcp") || r.url.includes("/skills") || r.url.includes("/bamboo/config")),
  ).toBe(false)
})

test("searchable category at compact height selects with Return and fits the window", async () => {
  const app = await start(560, false)
  await app.press("id:show-settings")
  await pressWhenReady(app, "id:settings-category")
  await app.waitFor("id:settings-category-search")
  await app.type("id:settings-category-search", "MCP")
  await app.waitFor("role:option[MCP]")
  const frame = app.layout("role:option[MCP]")!
  expect(frame.x >= 0 && frame.y >= 0 && frame.x + frame.width <= 560 && frame.y + frame.height <= 370).toBe(true)
  await app.keyboard.press("enter")
  await app.waitFor("id:connect-from-tab")
  await app.press("id:settings-category")
  await app.waitFor("id:settings-category-search")
  expect(app.value("id:settings-category-search")).toBe("")
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.shows("id:settings-category-search"))
})

for (const hasDraft of [false, true])
  test("verified defaults refresh only a pristine chat, drafted=" + hasDraft, async () => {
    const app = await start()
    if (hasDraft) await app.type("id:message-input", "保留当前模型和权限")
    await openProviders(app)
    await app.waitFor("id:chat-model")
    await app.press("id:chat-model")
    await app.waitFor("id:chat-model-search")
    await app.type("id:chat-model-search", "beta")
    await app.press("role:option[beta]")
    await app.waitUntil(() => app.enabled("id:provider-save"))
    await app.press("id:settings-back")
    await app.waitFor("id:modal")
    await app.press("id:cancel")
    await app.waitUntil(() => !app.shows("id:modal"))
    expect(app.enabled("id:provider-save")).toBe(true)
    await app.press("id:provider-save")
    await app.waitFor("text:已保存")
    await app.waitUntil(() => app.requests().filter((r) => r.url === base + "/v1/bamboo/provider-catalog").length === 2)
    await app.press("id:settings-back")
    await app.waitFor("text:按需确认")
    expect(
      app
        .texts()
        .join("")
        .includes(hasDraft ? "alpha" : "beta"),
    ).toBe(true)
    expect(app.value("id:message-input")).toBe(hasDraft ? "保留当前模型和权限" : "")
  })

for (const cycle of ["wake", "foreground"])
  test(
    "Magpie reconciles a detached binding on " + cycle,
    async () => {
      const magpie = { model: "alpha", following: true }
      const app = await start(1180, true, false, "default", false, false, magpie)
      const reads = (url: string) => app.requests().filter((r) => r.url === url).length
      const handoff = api + "bamboo/settings/magpie/handoff"
      // Wait for the initial follow to reconcile, including its provider catalog read.
      await app.waitUntil(() => reads(base + "/v1/bamboo/provider-catalog") === 2)
      expect(reads(handoff)).toBe(1)
      expect(app.texts().join("").includes("alpha")).toBe(true)
      const before = reads(route)
      let simulated = true
      try {
        if (cycle === "foreground") await app.setLifecycle("background")
        magpie.model = "beta"
        magpie.following = false
        if (cycle === "foreground") await app.setLifecycle("active")
        else await app.wake()
      } catch (error) {
        // Device targets have no synthetic lifecycle. Verify the same detach on their next poll.
        if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error
        simulated = false
        magpie.model = "beta"
        magpie.following = false
      }
      await app.waitUntil(() => reads(handoff) >= 2, { timeout: simulated ? 1500 : 12000 })
      await app.waitUntil(() => app.texts().join("").includes("beta"), { timeout: 1500 })
      expect(reads(handoff)).toBe(2)
      expect(reads(route)).toBe(before + 1)
      expect(app.requests().some((r) => r.method === "POST")).toBe(false)
    },
    25000,
  )

test("Magpie rechecks an unchanged binding after reconnecting to the same origin", async () => {
  // The initial execution defaults still advertise alpha. The binding readback supplies beta.
  const app = await start(1180, true, false, "default", false, false, { model: "beta" })
  const reads = (url: string) => app.requests().filter((r) => r.url === url).length
  await app.waitUntil(() => app.texts().join("").includes("beta"))
  await app.press("id:show-settings")
  await pressWhenReady(app, "id:tab-system")
  await app.waitFor("id:connect")
  const before = reads(route)
  await app.press("id:connect")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("id:message-input")
  await app.waitUntil(() => app.texts().join("").includes("beta"))
  expect(reads(api + "bamboo/settings/magpie/handoff")).toBe(2)
  expect(reads(route)).toBe(before + 2)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})

for (const disconnect of [true, false])
  test(
    "Magpie accepts a newer follow after " + (disconnect ? "disconnect" : "saving only"),
    async () => {
      const magpie = { model: "alpha", following: disconnect, revision: 1, host: "fixture", pending: false }
      const app = await start(1180, true, false, "default", false, false, magpie)
      const reads = () => app.requests().filter((r) => r.url === api + "bamboo/settings/magpie/handoff").length
      async function poll() {
        const before = reads()
        try {
          await app.wake()
        } catch (error) {
          // On device targets the regular foreground poll replaces the simulated wake.
          if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error
        }
        await app.waitUntil(() => reads() > before, { timeout: 12000 })
        await app.waitUntil(() => app.enabled("id:magpie-review"))
      }
      await openProviders(app)
      if (!disconnect) {
        await pressWhenReady(app, "id:magpie-review")
      }
      const action = disconnect ? "id:magpie-disconnect" : "id:magpie-apply"
      await pressWhenReady(app, action)
      const confirm = "id:modal >> id:confirm"
      await app.waitUntil(() => app.shows(confirm) && app.enabled(confirm))
      expect(app.requests().some((r) => r.method === "POST")).toBe(false)
      await pressWhenReady(app, confirm)
      const receipt = disconnect ? "Magpie 不再是新会话的默认供应商。" : "Magpie 供应商已保存，聊天默认供应商未更改。"
      await app.waitFor("text:" + receipt)
      // A stale poll at the receipt revision cannot restore the previous follow.
      magpie.revision = 2
      magpie.following = true
      await poll()
      expect(app.shows("text:" + receipt)).toBe(true)
      expect(app.shows("id:magpie-disconnect")).toBe(false)
      magpie.model = "beta"
      magpie.revision = disconnect ? 3 : 1
      if (!disconnect) {
        magpie.host = "restarted"
        magpie.pending = true
      }
      await poll()
      await app.waitFor("text:模型：beta", { timeout: 1500 })
      expect(app.shows("id:magpie-disconnect")).toBe(true)
      expect(app.shows("text:" + receipt)).toBe(false)
      expect(app.texts().join("").includes("正在检查 Magpie")).toBe(!disconnect)
      expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
    },
    30000,
  )

test("Magpie refreshes a clean provider form and new chat from the confirmed Host binding without writing", async () => {
  const magpie = { model: "alpha" }
  const app = await start(1180, true, false, "default", false, false, magpie)
  await openProviders(app)
  await app.waitFor("id:magpie-disconnect")
  expect(app.shows("id:magpie-apply")).toBe(false)
  magpie.model = "beta"
  await app.waitFor("text:模型：beta", { timeout: 12000 })
  await app.waitFor("text:beta")
  await app.press("id:settings-back")
  await app.waitFor("text:按需确认")
  expect(app.texts().join("").includes("beta")).toBe(true)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
}, 25000)

test("Magpie defers a provider refresh until editing is cancelled at the same revision", async () => {
  const magpie = { model: "alpha" }
  const app = await start(1180, true, false, "default", false, false, magpie)
  await openProviders(app)
  await app.waitFor("id:magpie-disconnect")
  await app.press("id:instance-edit-local")
  await app.waitFor("id:modal")
  const reads = () => app.requests().filter((r) => r.url === route).length
  const before = reads()
  magpie.model = "beta"
  // The conversation watcher fetches the new binding while the editor is open.
  await app.waitUntil(() => reads() > before, { timeout: 12000 })
  expect(app.shows("id:modal")).toBe(true)
  const afterSwitch = reads()
  await app.press("id:cancel")
  await app.waitUntil(() => reads() > afterSwitch, { timeout: 1500 })
  await app.waitFor("text:beta")
  await app.waitFor("text:模型：beta")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
}, 25000)

test("draft prediction is opt-in, ignores slash commands, and only inserts a suggestion on demand", async () => {
  const app = await start()
  await app.type("id:message-input", "不发送")
  await app.wait(800)
  expect(app.requests().some((r) => r.url === predict)).toBe(false)
  await app.press("id:show-settings")
  await pressWhenReady(app, "id:draft-completion")
  await app.press("id:settings-back")
  await app.clear("id:message-input")
  await app.type("id:message-input", "/help")
  await app.wait(800)
  expect(app.requests().some((r) => r.url === predict)).toBe(false)
  await app.clear("id:message-input")
  await app.type("id:message-input", "请帮我")
  await app.waitFor("id:draft-suggestion")
  expect(app.value("id:message-input")).toBe("请帮我")
  await app.keyboard.press("tab")
  await app.waitUntil(() => app.value("id:message-input") === "请帮我测试一下")
  expect(
    app
      .requests()
      .filter((r) => r.method === "POST")
      .map((r) => r.url),
  ).toEqual([predict])
}, 18000)

test("off-line connection lands at the backend field and refuses a remote origin", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1000, height: 760 })
  await app.press("id:open-connection")
  await app.waitFor("id:backend-url")
  await app.clear("id:backend-url")
  await app.type("id:backend-url", "https://example.org")
  await app.press("id:connect")
  await app.waitFor("text:请输入本机 Bamboo 的服务地址")
  expect(app.requests().length).toBe(0)
})

test("a photo-only draft never silently inherits a new automatic permission default", async () => {
  const app = await start()
  await app.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await app.waitFor("id:photo-0")
  await app.press("id:show-settings")
  await app.waitFor("id:settings-search")
  await app.type("id:settings-search", "permissions")
  await app.press("id:tab-permissions")
  await app.waitFor("id:catalog-mode")
  await app.press("id:catalog-mode")
  await app.press("role:option[不再询问]")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:已保存并核对设置")
  await app.press("id:settings-back")
  await app.waitFor("text:按需确认")
  await app.press("id:send")
  await app.waitUntil(() => app.requests().some((r) => r.url === api + "chat"))
  const body = JSON.parse(app.requests().find((r) => r.url === api + "chat")!.body!)
  expect(body.images.length).toBe(1)
  expect(body.permission_mode).toBe("default")
})
for (const failed of [false, true])
  test("saving a stricter default cannot submit stale auto even if the rule readback fails=" + failed, async () => {
    const app = await start(1180, true, false, "auto", false, failed)
    await app.waitFor("text:不再询问")
    await app.type("id:message-input", "草稿")
    await app.press("id:show-settings")
    await app.waitFor("id:settings-search")
    await app.type("id:settings-search", "permissions")
    await app.press("id:tab-permissions")
    await app.waitFor("id:catalog-mode")
    await app.press("id:catalog-mode")
    await app.press("role:option[按需确认]")
    await app.waitFor("id:confirm")
    await app.press("id:confirm")
    await app.waitFor(failed ? "id:catalog-error" : "text:已保存并核对设置")
    await app.press("id:settings-back")
    await app.waitFor("text:按需确认")
    await app.press("id:send")
    await app.waitUntil(() => app.requests().some((r) => r.url === api + "chat"))
    const body = JSON.parse(app.requests().find((r) => r.url === api + "chat")!.body!)
    expect(body.permission_mode ?? "default").toBe("default")
    expect(app.requests().filter((r) => r.url === base + "/v1/bamboo/provider-catalog").length).toBe(1)
  })

test("server Ultra preference and an explicit ordinary first turn keep different thinking modes", async () => {
  const app = await start(1180, true, false, "default", true)
  await app.waitFor("text:Ultra")
  await app.press("id:model-effort-picker")
  await app.waitFor("id:effort-levels")
  await app.press("id:effort-levels")
  await app.waitFor("id:effort-option-high")
  await app.press("id:effort-option-high")
  await app.keyboard.press("escape")
  await app.type("id:message-input", "普通推理")
  await app.press("id:send")
  await app.waitUntil(() => app.requests().some((r) => r.url === api + "chat"))
  const body = JSON.parse(app.requests().find((r) => r.url === api + "chat")!.body!)
  expect([body.thinking_mode, body.reasoning_effort]).toEqual(["standard", "high"])
})

const inlineSetup = (origin: string, enabled: boolean) => ({
  [origin + "/api/v1/sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [], total: 0 } },
  [origin + "/api/v1/execute/defaults"]: { body: enabled ? { provider: "local", model: "alpha" } : {} },
  [origin + "/v1/bamboo/provider-catalog"]: {
    body: {
      providers: [{ id: "local", enabled: true, display_name: "Local" }],
      models: [{ reference: { provider: "local", model: "alpha" } }],
    },
  },
  [origin + "/api/v1/bamboo/settings/provider-instances"]: {
    body: {
      instances: [
        { id: "local", label: "Local", type: "openai", enabled: true, config: { runtime_models: ["alpha"] } },
      ],
      ...(enabled
        ? { defaults: { chat: { provider: "local", model: "alpha" } }, default_provider_instance_id: "local" }
        : {}),
    },
  },
})
const bootstrap = {
  schema_version: 1,
  api: { canonical_base_path: "/api/v1" },
  server: { product: "bamboo" },
  auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
  capabilities: ["magpie.handoff.v1"],
}
test("home setup validates the first model before returning to the draft", async () => {
  let saved = false
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 900,
    storage: { "lotus.backend": base },
    network: {
      ...inlineSetup(base, false),
      [api + "bootstrap"]: { body: { ...bootstrap, capabilities: [] } },
      [api + "bamboo/setup/status"]: { body: { model_setup_in_app: true } },
      [route]: () => inlineSetup(base, saved)[route],
      ["POST " + route + "/local/probe"]: { body: { status: "ready" } },
      ["POST " + api + "bamboo/config"]: () => {
        saved = true
        return { body: {} }
      },
    },
  })
  await app.waitFor("id:configure-first-model")
  await app.type("id:message-input", "第一条还没发出去")
  await app.press("id:configure-first-model")
  await app.waitFor("id:first-model-hint")
  await app.press("id:provider-save")
  await app.waitFor("id:message-input")
  expect(saved).toBe(true)
  expect(app.count("id:configure-first-model")).toBe(0)
  expect(app.value("id:message-input")).toBe("第一条还没发出去")
  expect(app.texts().join("").includes("alpha")).toBe(true)
  expect(app.enabled("id:send")).toBe(true)
})

test("home setup keeps an unconfirmed default out of new messages across restarts", async () => {
  let saved = false, writes = 0
  const launch = (storage: Record<string, string>) =>
    open("./App.tsx", {
      platform: "macos",
      width: 1180,
      height: 900,
      storage,
      network: {
        ...inlineSetup(base, saved),
        [api + "bootstrap"]: { body: { ...bootstrap, capabilities: [] } },
        [api + "bamboo/setup/status"]: { body: { model_setup_in_app: true } },
        [route]: () => inlineSetup(base, saved)[route],
        ["POST " + route + "/local/probe"]: { body: { status: "ready" } },
        ["POST " + api + "bamboo/config"]: () => {
          writes++
          saved = true
          return { body: "{" }
        },
      },
    })
  const first = await launch({ "lotus.backend": base })
  await first.waitFor("id:configure-first-model")
  await first.press("id:configure-first-model")
  await first.waitFor("id:first-model-hint")
  await first.press("id:provider-save")
  await first.waitFor("id:settings-error")
  expect(writes).toBe(1)

  const next = await launch(first.storage())
  await next.waitFor("id:configure-first-model")
  await next.type("id:message-input", "继续核对并保留这条草稿")
  expect(next.enabled("id:send")).toBe(false)
  await next.press("id:configure-first-model")
  await next.waitFor("id:first-model-hint")
  await next.press("id:provider-save")
  await next.waitFor("id:message-input")
  await next.waitUntil(() => next.enabled("id:send"))
  expect(next.value("id:message-input")).toBe("继续核对并保留这条草稿")
  expect(next.count("id:configure-first-model")).toBe(0)
  expect(writes).toBe(1)
})

for (const available of [true, false]) {
  test("local Magpie notification rechecks selection before review, available=" + available, async () => {
    let reads = 0
    const app = await open("./App.tsx", {
      platform: "macos",
      width: 1180,
      height: 960,
      storage: { "lotus.backend": base },
      network: {
        ...inlineSetup(base, true),
        [api + "bootstrap"]: { body: bootstrap },
        [api + "bamboo/settings/magpie/handoff"]: () => ({
          body: {
            available,
            host_incarnation: "host",
            provider_revision: ++reads,
            api_key: "never-render",
            ...(available
              ? {
                  model: "next",
                  gateway: "http://127.0.0.1:18400",
                  native_protocols: ["chat"],
                  handoff_digest: "b".repeat(64),
                }
              : { active_provider_instance_id: "local" }),
          },
        }),
      },
    })
    await app.waitFor("id:magpie-open-review")
    expect(reads).toBe(1)
    await app.press("id:magpie-open-review")
    await app.waitFor(available ? "id:magpie-protocol" : "id:magpie-disconnect")
    expect(reads).toBe(2)
    expect(app.requests().some((r) => r.method === "POST")).toBe(false)
    expect(app.texts().join().includes("never-render")).toBe(false)
  })
}

test("one Magpie watcher invalidates a changed selection before a pending confirmation can write", async () => {
  let changed = false,
    reads = 0
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 960,
    storage: { "lotus.backend": base },
    network: {
      ...inlineSetup(base, true),
      [api + "bootstrap"]: { body: bootstrap },
      [api + "bamboo/settings/magpie/handoff"]: () => {
        reads++
        return {
          body: {
            available: true,
            follow_supported: true,
            host_incarnation: "host",
            // The selected handoff can change without a provider write.
            provider_revision: 1,
            model: changed ? "beta" : "alpha",
            gateway: "http://127.0.0.1:18400",
            native_protocols: ["chat"],
            handoff_digest: (changed ? "b" : "a").repeat(64),
          },
        }
      },
    },
  })
  await app.waitFor("id:magpie-open-review")
  expect(reads).toBe(1)
  await app.press("id:magpie-open-review")
  await app.waitFor("id:magpie-chat")
  await app.press("id:magpie-chat")
  await app.press("id:magpie-apply")
  await app.waitFor("id:confirm")
  expect(reads).toBe(2)
  changed = true
  await app.waitUntil(() => app.texts().join("").includes("重新核对"), { timeout: 12000 })
  expect(reads).toBe(3)
  expect(app.shows("id:confirm")).toBe(false)
  expect(app.shows("id:magpie-apply")).toBe(false)
  await app.press("id:magpie-review")
  await app.waitFor("text:模型：beta")
  expect(app.texts().join("").includes("已有会话保留原模型")).toBe(false)
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
}, 25000)

test("opt-in remote shortcut never sends a request until sign-in and never persists credentials", async () => {
  const host = "https://example.test",
    key = "lotus.connection.origin.v1"
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 900,
    storage: { [key]: host },
    network: {
      ...inlineSetup(host, true),
      [host + "/api/v1/bootstrap"]: (r) => ({
        body: {
          ...bootstrap,
          auth: {
            policy: "credential_required",
            password_enabled: false,
            device_auth_enabled: true,
            request_state:
              new Headers(r.headers).get("Authorization") === "Bearer ephemeral" ? "authenticated" : "unauthenticated",
          },
        },
      }),
    },
  })
  await app.waitFor("id:signin-saved")
  expect(app.requests().length).toBe(0)
  await app.press("id:signin-saved")
  expect(app.value("id:backend-url")).toBe(host)
  expect(app.value("id:auth-value")).toBe("")
  await app.press("id:auth-method")
  await pressWhenReady(app, "role:option[设备令牌]")
  await app.type("id:auth-value", "ephemeral")
  await app.press("id:connect")
  await app.waitFor("id:permission")
  await app.waitUntil(() => app.enabled("id:permission"))
  expect(app.storage()[key]).toBe(host)
  expect(JSON.stringify(app.storage()).includes("ephemeral")).toBe(false)
  expect(app.requests().some((r) => r.url.includes("magpie"))).toBe(false)
})
test("remote open policy is rejected and an invalid saved address cannot trigger navigation", async () => {
  const host = "https://example.test"
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 900,
    storage: { "lotus.connection.origin.v1": host + "/?token=never-render" },
    network: { [host + "/api/v1/bootstrap"]: { body: bootstrap } },
  })
  await app.waitFor("id:open-connection")
  expect(app.count("id:signin-saved")).toBe(0)
  await pressWhenReady(app, "id:open-connection")
  await pressWhenReady(app, "id:connection-mode")
  await pressWhenReady(app, "role:option[远程 HTTPS]")
  await app.clear("id:backend-url")
  await app.type("id:backend-url", host)
  await app.press("id:connect")
  await app.waitFor("text:远程 Bamboo 必须启用密码或设备令牌验证。")
  expect(app.requests().length).toBe(1)
  expect(app.texts().join().includes("never-render")).toBe(false)
})

test("a new remote address is remembered only after explicit opt-in and successful authentication", async () => {
  const host = "https://studio.test:8443",
    key = "lotus.connection.origin.v1"
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 900,
    network: {
      ...inlineSetup(host, true),
      [host + "/api/v1/bootstrap"]: (r) => ({
        body: {
          ...bootstrap,
          auth: {
            policy: "credential_required",
            device_auth_enabled: true,
            request_state:
              new Headers(r.headers).get("Authorization") === "Bearer verified-test"
                ? "authenticated"
                : "unauthenticated",
          },
        },
      }),
    },
  })
  await app.waitFor("id:open-connection")
  await pressWhenReady(app, "id:open-connection")
  await pressWhenReady(app, "id:connection-mode")
  await pressWhenReady(app, "role:option[远程 HTTPS]")
  await app.clear("id:backend-url")
  await app.type("id:backend-url", host + "/api/v1")
  await app.press("id:auth-method")
  await pressWhenReady(app, "role:option[设备令牌]")
  await app.press("id:remember-address")
  await app.type("id:auth-value", "rejected-test")
  await app.press("id:connect")
  await app.waitFor("text:请使用 Bamboo 访问密码或设备令牌登录")
  expect(key in app.storage()).toBe(false)
  await app.type("id:auth-value", "verified-test")
  await app.press("id:connect")
  await app.waitUntil(() => app.storage()[key] === host)
  expect("lotus.backend" in app.storage()).toBe(false)
  expect(JSON.stringify(app.storage()).includes("verified-test")).toBe(false)
  expect(JSON.stringify(app.storage()).includes("rejected-test")).toBe(false)
})

test("a forgotten address stays disconnected and leaves unrelated data intact", async () => {
  const key = "lotus.connection.origin.v1"
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 900,
    storage: { [key]: "https://studio.test", marker: "keep" },
    network: {},
  })
  await app.waitFor("id:forget-saved")
  await app.press("id:forget-saved")
  await app.waitUntil(() => app.count("id:signin-saved") === 0)
  expect(key in app.storage()).toBe(false)
  expect(app.storage().marker).toBe("keep")
  expect(app.requests().length).toBe(0)
})

test("unchecking remember on an authenticated loopback host removes its saved address", async () => {
  const key = "lotus.connection.origin.v1"
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 900,
    storage: { [key]: base },
    network: {
      ...inlineSetup(base, true),
      [api + "bootstrap"]: (r) => ({
        body: {
          ...bootstrap,
          auth: {
            policy: "credential_required",
            device_auth_enabled: true,
            request_state:
              new Headers(r.headers).get("Authorization") === "Bearer verified-test"
                ? "authenticated"
                : "unauthenticated",
          },
        },
      }),
    },
  })
  await app.waitFor("id:signin-saved")
  await app.press("id:signin-saved")
  await app.press("id:auth-method")
  await pressWhenReady(app, "role:option[设备令牌]")
  await app.type("id:auth-value", "verified-test")
  await app.press("id:connect")
  await app.waitFor("id:settings")
  await app.press("id:settings")
  await pressWhenReady(app, "id:tab-system")
  await app.waitFor("id:remember-address")
  await app.press("id:remember-address")
  await app.waitUntil(() => !(key in app.storage()))
  expect("lotus.backend" in app.storage()).toBe(false)
  expect(JSON.stringify(app.storage()).includes(base)).toBe(false)
  expect(JSON.stringify(app.storage()).includes("verified-test")).toBe(false)
})

test("an English connection check rejects a remote origin before sending anything", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1100,
    height: 820,
    storage: { "lotus.preferences.v1": JSON.stringify({ locale: "en-US" }) },
  })
  await app.waitFor("text:Connect to Bamboo")
  await app.press("id:open-connection")
  await app.waitFor("id:backend-url")
  await app.clear("id:backend-url")
  await app.type("id:backend-url", "https://example.org")
  await app.press("id:connect")
  await app.waitFor("text:Enter a local Bamboo server address.")
  expect(app.requests().length).toBe(0)
})

test("home keeps the first-model setup entry usable after a temporary status failure", async () => {
  let recovered = false
  const app = await open("./App.tsx", {
    platform: "macos", width: 1100, height: 880,
    storage: { "lotus.backend": base },
    network: {
      ...inlineSetup(base, false),
      [api + "bootstrap"]: { body: { ...bootstrap, capabilities: [] } },
      [api + "bamboo/setup/status"]: () => recovered
        ? { body: { model_setup_in_app: true } } : { status: 503, body: "hidden-error" },
    },
  })
  await app.waitFor("id:configure-first-model")
  expect(app.texts().join("").includes("hidden-error")).toBe(false)
  recovered = true
  await app.press("id:configure-first-model")
  await app.waitFor("id:first-model-hint")
  expect(app.requests().filter(r => r.url.includes("/probe") || r.url.endsWith("/bamboo/config") && r.method === "POST").length).toBe(0)
})
