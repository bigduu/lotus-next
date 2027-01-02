import { expect, test, type App } from "nsh/test"
import { api, composerApp, root, type Routes } from "./composerHarness"
import { retentionKey } from "./DraftStorage"

const settings = api + "bamboo/settings/provider-instances"
const session = api + "sessions/one"
const guidance = session + "/guidance"
const chat = { provider: "local", model: "alpha" }
const vision = { provider: "other", model: "alpha" }
const profile = "49".repeat(16)
const config = (direct: boolean | null, fallback = false) => ({
  defaults: { chat, ...(fallback ? { vision } : {}) },
  instances: [chat, vision].map(({ provider, model }) => ({
    id: provider, label: provider, enabled: true, type: "openai",
    config: {
      runtime_models: [model],
      model_capabilities: { [model]: { supports_vision: provider === "other" ? true : direct } },
    },
  })),
})
const waiting: Routes = {
  [api + "runs/active"]: { body: { sessions: [{ session_id: "one", run_id: "r" }] } },
  [session]: { headers: { etag: '"one"' }, body: { session: { ...root, is_running: true, activity: "running" } } },
  [guidance]: { body: { messages: [] } },
  ["POST " + guidance]: req => ({ body: { activation_pending: false, id: JSON.parse(req.body!).id } }),
}
const writes = (a: App) => a.requests().filter(r => r.method === "POST")
async function picture(a: App, waitForSession = true) {
  if (waitForSession) await a.waitFor("text:First session")
  await a.waitUntil(() => a.enabled("id:attach-photo"))
  await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await a.waitFor("id:photo-0")
}
function retained(a: App) {
  expect(writes(a).length).toBe(0)
  expect(a.shows("id:check-delivery")).toBe(false)
  expect(a.shows("id:photo-0")).toBe(true)
  expect(a.value("id:message-input")).toBe("Keep me")
  expect(JSON.parse(a.storage()[retentionKey] || "[]").every((copy: { value: { delivery?: unknown } }) =>
    !copy.value.delivery)).toBe(true)
}

for (const mode of ["first", "existing", "guidance"]) {
  const queued = mode === "guidance"
  const send = queued ? "id:guide-send" : "id:send"
  const start = (routes: Routes) => composerApp(mode === "first" ? "" : "one", {
    ...(queued ? waiting : {}), ...routes,
  }, {}, "./ComposerFixture.tsx", mode === "first" ? profile : undefined)

  test(mode + " blocks explicitly unsupported photos while leaving text editable", async () => {
    const a = await start({ [settings]: { body: config(false) } })
    if (queued) await a.waitFor(send)
    await picture(a, mode !== "first")
    await a.type("id:message-input", "Keep me")
    expect(a.enabled(send)).toBe(false)
    expect(a.shows("text:当前模型不能识别图片。请选择支持图片的模型，或在设置中配置视觉模型。")).toBe(true)
    retained(a)
    await a.press("id:remove-photo-0")
    await a.waitUntil(() => a.enabled(send))
    expect(a.shows("id:image-route")).toBe(false)
  })

  test(mode + " reviews changed fallback before sending any photo or recording an attempt", async () => {
    let fallback = false
    const a = await start({ [settings]: () => ({ body: config(!fallback, fallback) }) })
    if (queued) await a.waitFor(send)
    await picture(a, mode !== "first")
    await a.type("id:message-input", "Keep me")
    await a.waitUntil(() => a.enabled(send))
    fallback = true
    await a.press(send)
    await a.waitUntil(() => a.shows("id:image-route") || !!writes(a).length)
    retained(a)
    expect(a.shows("text:图片可能会发送给 other / alpha 分析。")).toBe(true)
    await a.waitUntil(() => a.enabled(send))
    await a.press(send)
    await a.waitUntil(() => !a.shows("id:photo-0"))
    expect(writes(a).length).toBe(1)
    const body = JSON.parse(writes(a)[0].body!)
    expect(body.images.length).toBe(1)
    expect(body.message ?? body.text).toBe("Keep me")
    expect(body.model_ref).toEqual(mode === "first" ? chat : undefined)
    expect(body.provider).toBe(mode === "first" ? "local" : undefined)
    expect(body.expected_root_mode).toEqual(mode === "existing" ? {
      birth_token: root.root_mode_birth_token,
      epoch: root.root_mode_transition_epoch,
      tool_authority_revision: root.root_tool_authority_revision,
    } : undefined)
  })
}

test("unknown image capability is disclosed and preserves older host sends", async () => {
  const a = await composerApp("one", { [settings]: { body: config(null) } })
  await picture(a)
  expect(a.shows("text:当前模型的图片能力尚未验证。")).toBe(true)
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => !a.shows("id:photo-0"))
  expect(writes(a).length).toBe(1)
})

for (const queued of [false, true]) {
  test((queued ? "guidance" : "chat") + " preserves a kept draft when owner settings cannot be read again", async () => {
    let denied = false
    const send = queued ? "id:guide-send" : "id:send"
    const a = await composerApp("one", {
      ...(queued ? waiting : {}),
      [settings]: () => denied ? { status: 403, body: {} } : { body: config(true) },
    })
    if (queued) await a.waitFor(send)
    await picture(a)
    await a.type("id:message-input", "Keep me")
    await a.waitUntil(() => a.enabled("id:save-draft"))
    await a.press("id:save-draft")
    await a.waitUntil(() => a.enabled(send) && !!a.storage()[retentionKey])
    const saved = a.storage()[retentionKey]
    denied = true
    await a.press(send)
    await a.waitFor("text:无法确认图片发送目标。草稿已保留，请核对模型后再发送。")
    retained(a)
    expect(a.storage()[retentionKey]).toBe(saved)
  })
}

test("a changed session model prevents an upload even if both routes accept images", async () => {
  let provider = "local"
  const a = await composerApp("one", {
    [settings]: { body: config(true) },
    [session]: () => ({ headers: { etag: '"1"' }, body: { session: { ...root, provider } } }),
  })
  await a.waitFor("text:First session")
  await picture(a)
  await a.type("id:message-input", "Keep me")
  await a.waitUntil(() => a.enabled("id:send"))
  provider = "other"
  await a.press("id:send")
  await a.waitFor("text:无法确认图片发送目标。草稿已保留，请核对模型后再发送。")
  retained(a)
})

for (const change of ["chat-url", "fallback-url", "type", "target"]) {
  test("a reused model ID with a changed " + change + " requires review before upload", async () => {
    let changed = false
    const endpoint = "https://changed.example.invalid/only-in-memory"
    const a = await composerApp("one", {
      [settings]: () => {
        const fallback = change === "fallback-url"
        const body = config(!fallback, fallback)
        const instance = body.instances[fallback ? 1 : 0]
        if (changed) {
          if (change === "type") instance.type = "anthropic"
          else Object.assign(instance.config, change === "target" ? { target_provider: "new-route" } : { base_url: endpoint })
        }
        return { body }
      },
    })
    await a.waitFor("text:First session")
    await picture(a)
    await a.type("id:message-input", "Keep me")
    await a.waitUntil(() => a.enabled("id:send"))
    changed = true
    await a.press("id:send")
    await a.waitUntil(() => a.shows("text:无法确认图片发送目标。草稿已保留，请核对模型后再发送。") || !!writes(a).length)
    retained(a)
    expect(JSON.stringify([a.storage(), a.texts()]).includes(endpoint)).toBe(false)
    await a.waitUntil(() => a.enabled("id:send"))
    await a.press("id:send")
    await a.waitUntil(() => !a.shows("id:photo-0"))
    expect(writes(a).length).toBe(1)
    expect(writes(a)[0].body!.includes(endpoint)).toBe(false)
  })
}

for (const ticket of [false, true]) {
  test((ticket ? "ticket" : "legacy") + " photo preserves the original wire contract", async () => {
    const a = await composerApp("one", {
      [session]: { headers: { etag: '"1"' }, body: { session: ticket ? root : { ...root, root_tool_authority_revision: null } } },
    })
    await a.waitFor("text:First session")
    if (ticket) await a.press("id:ticket")
    await picture(a)
    await a.waitUntil(() => a.enabled("id:send"))
    await a.press("id:send")
    await a.waitUntil(() => !a.shows("id:photo-0"))
    expect(writes(a).length).toBe(1)
    const body = JSON.parse(writes(a)[0].body!)
    expect(body.expected_root_mode).toBe(undefined)
    expect(body.thread_id).toBe(ticket ? "t" : undefined)
  })
}

for (const ultra of [false, true]) {
  test((ultra ? "Ultra" : "Standard") + " Supervisor uses the corresponding photo admission contract", async () => {
    const id = "bamboo-default-supervisor"
    const supervisor = {
      ...root, id, title: "Supervisor", root_orchestration_only: ultra, thinking_mode: ultra ? "ultra" : "standard",
    }
    const a = await composerApp(id, {
      // This host predates semantic work. A failed scope read, unlike a
      // confirmed absent endpoint, must not authorize an ordinary upload.
      [api + "tickets/scope"]: { status: 404 },
      [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [supervisor], total: 1 } },
      [api + "sessions/" + id]: { headers: { etag: '"1"' }, body: { session: supervisor } },
      [api + "history/" + id]: { body: { session_id: id, messages: [] } },
    })
    await a.waitFor("text:Supervisor")
    await picture(a, false)
    await a.waitUntil(() => a.enabled("id:send"))
    await a.press("id:send")
    await a.waitUntil(() => !a.shows("id:photo-0"))
    const body = JSON.parse(writes(a)[0].body!)
    expect(body.session_id).toBe(id)
    expect(body.correlation_id).toBe(undefined)
    expect(body.expected_root_mode?.birth_token).toBe(ultra ? undefined : root.root_mode_birth_token)
  })
}

for (const change of ["chat-url", "fallback-url", "fallback", "hidden", "query", "missing", "same", "hidden-same"] as const) {
  test("guidance activation after restart compares the original photo destination · " + change, async () => {
    const same = change === "same" || change === "hidden-same"
    const query = change.startsWith("hidden") || change === "query" ? "?region=1" : ""
    const endpoint = "https://first.example.invalid/provider" + query
    const routed = (next: boolean) => {
      if (change === "missing") return { status: 503 }
      const fallback = change === "fallback-url" || (change === "fallback" && next)
      const body = config(!fallback, fallback)
      Object.assign(body.instances[fallback ? 1 : 0].config, {
        base_url: !next || same ? endpoint : change === "query"
          ? "https://first.example.invalid/provider?region=2" : "https://second.example.invalid/provider" + query,
      })
      return { body }
    }
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const a = await composerApp("one", {
      ...waiting,
      [settings]: routed(false),
      ["POST " + guidance]: async request => {
        await hold
        return { status: 503, body: { id: JSON.parse(request.body!).id, activation_retry_required: true } }
      },
    })
    await a.waitFor("id:guide-send")
    await picture(a)
    await a.waitUntil(() => a.enabled("id:save-draft"))
    await a.press("id:save-draft")
    await a.waitUntil(() => a.shows("id:forget-draft") && a.enabled("id:guide-send"))
    try {
      await a.press("id:guide-send")
      await a.waitUntil(() => writes(a).length === 1)
      expect(a.shows("id:check-delivery") && a.enabled("id:check-delivery")).toBe(false)
    } finally {
      release()
    }
    await a.waitUntil(() => a.shows("id:check-delivery") && a.enabled("id:check-delivery"))
    expect(writes(a).length).toBe(1)
    const original = writes(a)[0].body!
    const saved = a.storage()
    expect(saved[retentionKey].includes(endpoint)).toBe(false)
    expect(original.includes(endpoint)).toBe(false)
    const b = await composerApp("one", { ...waiting, [settings]: routed(true) }, saved)
    await b.waitUntil(() => b.enabled("id:restore-draft"))
    await b.press("id:restore-draft")
    await b.waitFor("id:photo-0")
    await b.waitUntil(() => b.enabled("id:guide-send") || b.shows("id:guide-changed"))
    if (b.enabled("id:guide-send")) {
      await b.press("id:guide-send")
      await b.waitUntil(() => writes(b).length > 0 || b.shows("id:guide-changed"))
    }
    if (same) {
      expect(writes(b).map(r => r.body)).toEqual([original])
      await b.waitUntil(() => !b.shows("id:photo-0"))
    } else {
      expect(writes(b).length).toBe(0)
      expect(b.shows("id:guide-changed")).toBe(true)
      expect(b.shows("id:photo-0")).toBe(true)
      await b.waitUntil(() => b.shows("id:check-delivery") && b.enabled("id:check-delivery"))
      expect(b.enabled("id:check-delivery")).toBe(true)
      expect(writes(b).length).toBe(0)
      expect(b.storage()[retentionKey]).toBe(saved[retentionKey])
    }
  })
}

for (const change of [
  { permission_mode: "bypass" },
  { supervisor_dispatch_inherits_permission_mode: true },
]) {
  test("kept photo checks a protected session for " + Object.keys(change)[0], async () => {
    let sending = false
    const a = await composerApp("one", {
      [settings]: { body: config(true) },
      [session]: () => ({
        headers: { etag: '"one"' },
        body: { session: { ...root, ...(sending ? change : {}) } },
      }),
    })
    await picture(a)
    await a.type("id:message-input", "Keep me")
    await a.waitUntil(() => a.enabled("id:save-draft"))
    await a.press("id:save-draft")
    await a.waitUntil(() => a.shows("id:forget-draft") && a.enabled("id:send"))
    const saved = a.storage()[retentionKey]
    sending = true
    await a.press("id:send")
    await a.waitUntil(() => !!writes(a).length || a.shows("text:无法确认图片发送目标。草稿已保留，请核对模型后再发送。"))
    retained(a)
    expect(a.storage()[retentionKey]).toBe(saved)
  })

  test("photo route recheck catches a late change of " + Object.keys(change)[0], async () => {
    let reads = 0, sending = false
    const a = await composerApp("one", {
      ...waiting, [settings]: { body: config(true) },
      [session]: () => ({
        headers: { etag: '"one"' },
        body: { session: {
          ...root, is_running: true, activity: "running",
          ...(sending && ++reads >= 2 ? change : {}),
        } },
      }),
    })
    await a.waitFor("id:guide-send")
    await picture(a)
    await a.waitUntil(() => a.enabled("id:save-draft"))
    await a.press("id:save-draft")
    await a.waitUntil(() => a.shows("id:forget-draft") && a.enabled("id:guide-send"))
    const saved = a.storage()[retentionKey]
    sending = true
    await a.press("id:guide-send")
    await a.waitUntil(() => !!writes(a).length || a.shows("text:无法确认图片发送目标。草稿已保留，请核对模型后再发送。"))
    expect(reads >= 2).toBe(true)
    expect(writes(a).length).toBe(0)
    expect(a.shows("id:photo-0")).toBe(true)
    expect(a.shows("id:check-delivery")).toBe(false)
    expect(a.storage()[retentionKey]).toBe(saved)
  })
}
