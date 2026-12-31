import { expect, test, type App } from "nsh/test"
import { api, composerApp, knownImageRoute, root, supervisor, supervisorRoutes, type Routes } from "./composerHarness"
import { scope } from "./ProjectParityNetwork"

const endpoint = api + "chat", post = "POST " + endpoint
const input = "id:message-input", send = "id:send"
const attempts = (app: App) => app.requests().filter(r => r.method === "POST" && r.url === endpoint)
const payload = (app: App, index = 0) => JSON.parse(attempts(app)[index].body!)
const receipt = (id: string) => ({ session_id: supervisor, message_id: id, ingress_seq: 13, status: "accepted" })
const waitReady = (app: App, button: string) => app.waitUntil(() => app.shows(button) && app.enabled(button))
function pause() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { release, wait }
}
async function start(routes: Routes, ultra = true) {
  const app = await composerApp(supervisor, {
    ...supervisorRoutes(ultra, scope), ...knownImageRoute, ...routes,
  }, { "lotus.preferences.v1": JSON.stringify({ locale: "zh-CN", completion: false }) })
  await app.waitFor("text:Supervisor")
  await waitReady(app, input)
  return app
}
async function submit(app: App, value = "发布前核对") {
  await app.type(input, value)
  await waitReady(app, send)
  await app.press(send)
}
const waiting = "id:supervisor-sending", saved = "id:supervisor-saved"
const retry = "id:supervisor-retry", rejected = "id:supervisor-dismiss"
const scopeUrl = api + "tickets/scope"
const detail = api + "sessions/" + supervisor
const history = api + "history/" + supervisor
const refused = "text:无法确认工单发送目标。请核对会话和工单后重试。"
const supervisorSession = {
  ...root, id: supervisor, title: "Supervisor", thinking_mode: "ultra", root_orchestration_only: true,
}

test("a bound Supervisor shows a real pending message while the next draft remains editable", async () => {
  const hold = pause()
  const app = await start({
    [post]: async req => {
      await hold.wait
      return { body: receipt(JSON.parse(req.body!).message_id) }
    },
  })
  try {
    await submit(app)
    await app.waitUntil(() => attempts(app).length === 1)
    expect(app.shows(waiting)).toBe(true)
    expect(app.shows("text:发布前核对")).toBe(true)
    expect(app.enabled(input)).toBe(true)
    expect(app.value(input)).toBe("")
    const body = payload(app)
    expect(body.correlation_id).toBe(body.message_id)
    expect(new Headers(attempts(app)[0].headers).get("idempotency-key")).toBe(body.message_id)
    expect(body.expected_root_mode).toBe(undefined)
    await app.type(input, "下一条")
    expect(app.enabled(send)).toBe(false)
    await app.keyboard.press("enter")
    expect(attempts(app).length).toBe(1)
  } finally { hold.release() }
  await app.waitFor(saved)
  expect(app.value(input)).toBe("下一条")
  await waitReady(app, send)
  expect(attempts(app).length).toBe(1)
})

test("an unconfirmed reference retries the identical images and body without replacing newer edits", async () => {
  const hold = pause()
  let calls = 0
  const app = await start({
    [post]: async req => {
      if (++calls === 1) {
        await hold.wait
        return { status: 503 }
      }
      return { body: receipt(JSON.parse(req.body!).message_id) }
    },
  })
  try {
    await app.press("id:ticket")
    await app.waitFor("id:ticket-reference")
    await app.paste(input, { files: ["./fixtures/icon.png"] })
    await app.waitFor("id:photo-0")
    await submit(app)
    await app.waitUntil(() => calls === 1)
    expect(app.shows(waiting)).toBe(true)
    expect(app.shows("id:supervisor-photo-0")).toBe(true)
    expect(app.shows("id:photo-0") || app.shows("id:ticket-reference")).toBe(false)
    await app.type(input, "不同的新草稿")
  } finally { hold.release() }
  await waitReady(app, retry)
  await app.press(retry)
  await app.waitFor(saved)
  const first = payload(app)
  expect(first.images.length).toBe(1)
  expect([first.message, first.thread_id, first.in_reply_to, first.correlation_id]).toEqual(
    ["发布前核对", "t", "r", first.message_id],
  )
  expect(payload(app, 1)).toEqual(first)
  expect(attempts(app).length).toBe(2)
  expect(app.value(input)).toBe("不同的新草稿")
})

test("editing then emptying the next draft does not restore an earlier rejected input", async () => {
  const hold = pause()
  const app = await start({ [post]: async () => { await hold.wait; return { status: 400 } } })
  try {
    await submit(app)
    await app.waitUntil(() => attempts(app).length === 1)
    expect(app.enabled(input)).toBe(true)
    await app.type(input, "删除此稿")
    await app.clear(input)
  } finally { hold.release() }
  await waitReady(app, rejected)
  expect(app.value(input)).toBe("")
  expect(app.shows("text:发布前核对")).toBe(true)
  await app.press(rejected)
  await app.waitUntil(() => !app.shows(rejected))
  expect(attempts(app).length).toBe(1)
  expect(app.value(input)).toBe("")
})

for (const [label, change] of [
  ["missing sequence", { ingress_seq: undefined }],
  ["invalid sequence", { ingress_seq: 1.5 }],
  ["other message", { message_id: "other" }],
  ["other session", { session_id: "other" }],
  ["unknown status", { status: "ok" }],
] as const) {
  test("unverified work receipt restores the unchanged composer and reuses its ID for " + label, async () => {
    let writes = 0
    const app = await start({ [post]: req => {
      const result = receipt(JSON.parse(req.body!).message_id)
      return { body: ++writes === 1 ? { ...result, ...change } : result }
    } })
    await submit(app)
    await waitReady(app, retry)
    expect(app.value(input)).toBe("发布前核对")
    expect(app.shows(saved)).toBe(false)
    expect(app.enabled(send)).toBe(false)
    await app.press(retry)
    await app.waitFor(saved)
    expect(app.value(input)).toBe("")
    expect(payload(app, 1)).toEqual(payload(app))
    expect(writes).toBe(2)
  })
}

test("a refusal on replay cannot erase the unconfirmed delivery or enable a new send", async () => {
  let calls = 0
  const app = await start({ [post]: () => ({ status: ++calls === 1 ? 503 : 422 }) })
  await submit(app)
  await waitReady(app, retry)
  await app.clear(input)
  await app.type(input, "New text")
  await app.press(retry)
  await app.waitUntil(() => attempts(app).length === 2)
  await waitReady(app, retry)
  expect(app.shows(rejected)).toBe(false)
  expect(app.enabled(send)).toBe(false)
  expect(app.value(input)).toBe("New text")
  expect(payload(app, 1)).toEqual(payload(app))
})

test("an immediate refusal restores the previous citation and allows a corrected new submission", async () => {
  let calls = 0
  const app = await start({ [post]: req => {
    if (++calls === 1) return { status: 400 }
    return { body: receipt(JSON.parse(req.body!).message_id) }
  } })
  await app.press("id:ticket")
  await app.waitFor("id:ticket-reference")
  await submit(app)
  await app.waitFor("text:工单消息未被接受。草稿已恢复。")
  expect(app.value(input)).toBe("发布前核对")
  expect(app.shows("id:ticket-reference")).toBe(true)
  await app.clear(input)
  await app.type(input, "发布前核对!")
  await waitReady(app, send)
  await app.press(send)
  await app.waitFor(saved)
  expect(payload(app, 1).message).toBe("发布前核对!")
  expect(payload(app, 1).message_id === payload(app).message_id).toBe(false)
})

test("a failed Supervisor activation cannot resend input or start a different turn", async () => {
  let historyReads = 0
  const app = await start({
    [post]: req => ({ status: 202, body: { ...receipt(JSON.parse(req.body!).message_id), status: "start_failed" } }),
    [history]: () => { historyReads++; return { body: { session_id: supervisor, messages: [] } } },
  })
  await submit(app)
  await waitReady(app, rejected)
  expect(app.value(input)).toBe("")
  expect(app.shows(retry)).toBe(false)
  await app.type(input, "New draft")
  expect(app.enabled(send)).toBe(false)
  const before = historyReads
  await app.press("id:supervisor-check")
  await app.waitUntil(() => historyReads > before)
  await app.press(rejected)
  await waitReady(app, send)
  expect(app.value(input)).toBe("New draft")
  expect(attempts(app).length).toBe(1)
})

for (const [label, response] of [
  ["not readable", { status: 403 }],
  ["failed read", { status: 503 }],
  ["wrong target", { body: { ...scope, binding: { ...scope.binding, supervisor_session_id: "other" } } }],
  ["missing capability", { body: { ...scope, capabilities: { ticket_scope_v1: true } } }],
  ["read only", { body: { ...scope, mutation_enabled: false } }],
] as const) {
  test("the work composer cannot drop its authority guard on " + label, async () => {
    const app = await start({ [scopeUrl]: response })
    await submit(app)
    await app.waitFor(refused)
    expect(attempts(app)).toEqual([])
    expect(app.value(input)).toBe("发布前核对")
  })
}

for (const [kind, reply] of [
  ["standard", { body: scope }],
  ["pre-scope", { status: 404 }],
  ["legacy", { body: {} }],
  ["disabled", { body: { available: false, readable: false, mutation_enabled: false,
    capabilities: scope.capabilities, availability: { kind: "disabled", reason_code: "ticket_mutation_disabled" } } }],
  ["uninitialized", { body: { available: false, readable: false, mutation_enabled: true,
    capabilities: scope.capabilities, availability: { kind: "uninitialized", reason_code: "scope_uninitialized" } } }],
] as const) {
  test("ordinary chat without a citation keeps its original wire format for " + kind, async () => {
    const app = await start({
      [scopeUrl]: reply, [post]: req => ({ body: {
        session_id: supervisor, message_id: JSON.parse(req.body!).message_id, status: "accepted",
      } }),
    }, kind !== "standard")
    await submit(app)
    await app.waitUntil(() => attempts(app).length === 1 && !app.value(input))
    const body = payload(app)
    expect([body.correlation_id, body.thread_id, body.in_reply_to]).toEqual([undefined, undefined, undefined])
    expect(app.shows(waiting) || app.shows(saved) || app.shows(retry)).toBe(false)
    expect(app.requests().filter(r => r.url === scopeUrl).length).toBe(kind === "standard" ? 0 : 1)
  })
}

for (const change of ["binding", "scope", "model", "mode", "authority", "actor"]) {
  test("an explicit recheck cannot redirect the original message after a change of " + change, async () => {
    let changed = false
    const app = await start({
      [post]: { status: 503 },
      [scopeUrl]: () => changed && change === "scope" ? { status: 404 }
        : { body: changed && change === "binding" ? { ...scope, binding: { ...scope.binding, binding_revision: 3 } } : scope },
      [detail]: () => ({ headers: { etag: '"1"' }, body: { session: !changed ? supervisorSession : {
        ...supervisorSession,
        ...(change === "model" ? { model: "beta" } : change === "mode" ? { thinking_mode: "standard", root_orchestration_only: false }
          : change === "authority" ? { root_tool_authority_revision: 19 } : change === "actor" ? { created_at: "2026-12-04T00:00:00Z" } : {}),
      } } }),
    })
    await submit(app)
    await waitReady(app, retry)
    changed = true
    await app.press(retry)
    await app.waitFor(refused)
    expect(app.value(input)).toBe("发布前核对")
    expect(app.enabled(send)).toBe(false)
    expect(attempts(app).length).toBe(1)
  })
}

for (const status of [400, 503]) {
  test("recalling a message preserves the original draft through an unsuccessful work send · " + status, async () => {
    const app = await start({
      [history]: { body: { session_id: supervisor, messages: [
        { id: "prior", role: "user", content: "Previous question", created_at: root.created_at },
      ] } },
      [post]: { status },
    })
    await app.type(input, "Draft before recall")
    await app.press("id:sent")
    await app.waitFor("id:history-entry-0")
    await app.press("id:history-entry-0")
    await app.waitUntil(() => app.value(input) === "Previous question")
    await app.press(send)
    await app.waitUntil(() => attempts(app).length === 1 && app.value(input) === "Previous question")
    await app.press("id:sent")
    await app.waitFor("id:history-restore")
    await app.press("id:history-restore")
    expect(app.value(input)).toBe("Draft before recall")
    expect(app.enabled(send)).toBe(status === 400)
    expect(attempts(app).length).toBe(1)
  })
}

test("a partial overview does not prevent replaying an identical message to the original binding", async () => {
  let partial = false
  const app = await start({
    [scopeUrl]: () => ({ body: partial ? { ...scope, overview: { ...scope.overview, truncated: true, omitted_count: 1 } } : scope }),
    [post]: req => partial ? { body: receipt(JSON.parse(req.body!).message_id) } : { status: 503 },
  })
  await submit(app)
  await waitReady(app, retry)
  partial = true
  await app.press(retry)
  await app.waitUntil(() => app.shows(saved) || app.shows(refused))
  expect(app.shows(saved)).toBe(true)
  expect(payload(app, 1)).toEqual(payload(app))
  expect(app.value(input)).toBe("")
})

test("replaying the original image checks its provider even though the next draft has no images", async () => {
  const hold = pause()
  let changed = false
  const settings = api + "bamboo/settings/provider-instances"
  const config = knownImageRoute[settings].body
  const app = await start({
    [settings]: () => ({ body: !changed ? config : {
      ...config, instances: config.instances.map(item => ({
        ...item, config: { ...item.config, target_provider: "changed" },
      })),
    } }),
    [post]: async () => { await hold.wait; return { status: 503 } },
  })
  try {
    await app.paste(input, { files: ["./fixtures/icon.png"] })
    await app.waitFor("id:photo-0")
    await submit(app)
    await app.waitFor(waiting)
    await app.type(input, "Newer text")
  } finally { hold.release() }
  await waitReady(app, retry)
  changed = true
  await app.press(retry)
  await app.waitFor("text:无法确认图片发送目标。草稿已保留，请核对模型后再发送。")
  expect(attempts(app).length).toBe(1)
  expect(app.value(input)).toBe("Newer text")
  expect(app.shows("id:photo-0")).toBe(false)
  expect(app.shows("id:supervisor-photo-0")).toBe(true)
})

test("a scope recheck cannot replace work with ordinary chat after removing its capability", async () => {
  const app = await start({ [scopeUrl]: { status: 404 } }, false)
  await app.press("id:ticket")
  await app.waitFor("id:ticket-reference")
  await submit(app)
  await app.waitFor(refused)
  expect(attempts(app).length).toBe(0)
  expect(app.value(input)).toBe("发布前核对")
  expect(app.shows("id:ticket-reference")).toBe(true)
})

for (const access of ["bound", "offline"]) {
  test("an image-only message cannot be uploaded to work or silently fall back · " + access, async () => {
    const app = await start(access === "bound" ? {} : { [scopeUrl]: { error: "offline" } })
    await app.paste(input, { files: ["./fixtures/icon.png"] })
    await app.waitFor("id:photo-0")
    await waitReady(app, send)
    await app.press(send)
    await app.waitFor(access === "bound" ? "text:工单消息需要正文，最多 32768 个 UTF-8 字节。" : refused)
    expect(attempts(app).length).toBe(0)
    expect(app.shows("id:photo-0")).toBe(true)
    expect(app.shows(waiting)).toBe(false)
  })
}

test("a changed work authority epoch cannot receive an outstanding original request", async () => {
  let changed = false
  const app = await start({
    [scopeUrl]: () => ({ body: !changed ? scope : { ...scope, overview: {
      ...scope.overview, snapshot: { ...scope.overview.snapshot, authority_epoch: 3 },
    } } }),
    [post]: { status: 503 },
  })
  await submit(app)
  await waitReady(app, retry)
  changed = true
  await app.press(retry)
  await app.waitUntil(() => attempts(app).length > 1 || app.shows(refused))
  expect(attempts(app).length).toBe(1)
  expect(app.value(input)).toBe("发布前核对")
  expect(app.enabled(send)).toBe(false)
})

test("a work authority explicitly read-only on an older host never authorizes an ordinary POST", async () => {
  const app = await start({ [scopeUrl]: { body: { ...scope, mutation_enabled: false, capabilities: undefined } } })
  await submit(app)
  await app.waitUntil(() => attempts(app).length > 0 || app.shows(refused))
  expect(attempts(app).length).toBe(0)
  expect(app.value(input)).toBe("发布前核对")
})

test("a work response containing a receipt is not a definitive refusal even with an HTTP conflict", async () => {
  const app = await start({ [post]: req => ({ status: 409, body: {
    session_id: supervisor, message_id: JSON.parse(req.body!).message_id, ingress_seq: 2,
    error: { code: "root_chat_mode_conflict" },
  } }) })
  await submit(app)
  await app.waitUntil(() => app.shows(retry) || app.shows("text:工单消息未被接受。草稿已恢复。"))
  expect(app.shows(retry)).toBe(true)
  expect(app.enabled(send)).toBe(false)
  expect(attempts(app).length).toBe(1)
})
