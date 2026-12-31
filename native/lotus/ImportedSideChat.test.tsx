import { expect, test, type App } from "nsh/test"
import { api, chooseImportedModel, composerApp, origin, root } from "./composerHarness"

const main = { provider: "replacement", model: "sample" }
const original = { provider: "old", model: "sample" }
const other = { provider: "old", model: "other" }
const detail = api + "sessions/one", path = detail + "/side-chat"
const reply = {
  id: "answer", status: "completed", message: "Earlier question", answer: "Earlier answer",
  quote: { message_id: "old", text: "History" },
}
const failed = { id: "failed", status: "failed", message: "Later question", answer: "", quote: null }
const question = "id:side-question", submit = "id:side-send", retry = "id:side-retry-failed"
const hint = "id:imported-side-model-hint"
const posts = (app: App) => app.requests().filter(r => r.method === "POST")

type Case = "rebind" | "missing" | "same-provider" | "malformed" | "running" | "available" | "new" | "delayed" | "changed" | "rerouted"
async function visit(mode: Case, locale = "zh-CN") {
  let rebound = mode !== "rebind", stopped = false, reads = 0, details = 0
  const session = () => ({ ...root, ...(rebound ? main : original) })
  const available = ["available", "delayed", "changed", "rerouted"].includes(mode)
  const references = [main, available ? original : other]
  const snapshot = () => {
    const model = mode === "malformed" ? undefined : mode === "same-provider" ? { ...original, model: "missing" }
      : mode === "changed" && reads > 1 ? { ...original, model: "unavailable" }
      : mode === "rerouted" && reads > 1 ? main : original
    const tail = mode === "running" ? { ...failed, status: stopped ? "stopped" : "running" } : failed
    return { source_generation: "source", side_chat: mode === "new" ? null :
      { id: "side", model, preview: "", turns: [reply, tail] } }
  }
  const app = await composerApp("one", {
    [api + "sessions?kind=root&limit=60&offset=0"]: {
      body: { sessions: [session()], total: 1, features: ["session_side_chat"] },
    },
    [api + "execute/defaults"]: { body: main },
    [origin + "/v1/bamboo/provider-catalog"]: { body: {
      providers: references.map(({ provider }) => ({ id: provider, enabled: true, display_name: provider })),
      models: references.map(reference => ({ reference })),
    } },
    [detail]: () => ({
      delay: ++details > 1 && mode === "delayed" ? 900 : 0,
      headers: { etag: rebound ? '"3"' : '"2"' }, body: { session: session() },
    }),
    [api + "history/one"]: { body: {
      session_id: "one", messages: [{ id: "old", role: "assistant", content: "History", created_at: root.created_at }],
    } },
    ["PATCH " + detail]: () => {
      rebound = true
      return { headers: { etag: '"3"' }, body: { session: session() } }
    },
    [path]: () => { ++reads; return { body: snapshot() } },
    ["POST " + path + "/turns"]: { error: "lost" },
    ["POST " + path + "/runs/failed/stop"]: () => { stopped = true; return { status: 202 } },
  }, { "lotus.preferences.v1": JSON.stringify({ locale }) }, "./ImportedChatFixture.tsx", "a".repeat(32),
    false, mode === "running" ? {} : undefined)
  await app.waitFor("id:side-question")
  if (mode !== "new") await app.waitFor("text:Earlier answer")
  if (mode !== "running") {
    await app.waitUntil(() => app.enabled(question))
    await app.type(question, "Keep question")
  }
  return app
}

test("repairing the main route does not rebind an imported side chat with the same model name", async () => {
  const app = await visit("rebind")
  await app.waitFor("id:imported-model-hint")
  // A repair notice above a bare composer must not displace the input or the picker.
  for (const id of ["id:message-input", "id:model-effort-picker"]) {
    const box = app.layout(id)
    if (!box || box.clipped || box.hidden || box.height < 1 || box.y < 0 || box.y + box.height > 813)
      throw Error("Editor control out of view " + id + " " + JSON.stringify(box))
  }
  await chooseImportedModel(app, "id:model-option-replacement-sample")
  await app.waitFor("id:imported-model-hint", { state: "gone" })
  await app.waitUntil(() => app.enabled(question) && app.shows(retry))
  if (app.enabled(submit)) await app.press(submit)
  await app.waitUntil(() => app.enabled(question))
  expect(posts(app).length).toBe(0)
  expect(app.shows(hint)).toBe(true)
  expect(app.enabled(submit)).toBe(false)
  expect(app.enabled(retry)).toBe(false)
  expect(app.value(question)).toBe("Keep question")
  expect(app.requests().filter(r => r.method === "PATCH").length).toBe(1)
  await app.press("id:side-source-answer")
  await app.waitFor("text:Revealed old")
  await app.waitUntil(() => app.enabled("id:side-quote-answer"))
  await app.press("id:side-quote-answer")
  await app.waitUntil(() => app.value("id:message-input") === "> Earlier answer")
  expect(app.value(question)).toBe("Keep question")
  expect(posts(app).length).toBe(0)
})

for (const mode of ["same-provider", "malformed"] as const)
  test("incomplete imported side model blocks retry and send · " + mode, async () => {
    const app = await visit(mode)
    if (app.enabled(retry)) await app.press(retry)
    await app.waitUntil(() => app.enabled(question))
    expect(posts(app).length).toBe(0)
    expect(app.shows(hint)).toBe(true)
    expect(app.enabled(submit)).toBe(false)
    expect(app.enabled(retry)).toBe(false)
    expect(app.value(question)).toBe("Keep question")
  })

for (const mode of ["delayed", "changed"] as const)
  for (const action of [submit, retry])
    test("recheck the imported side model before posting · " + mode + " " + action, async () => {
      const app = await visit(mode)
      await app.waitUntil(() => app.enabled(action))
      await app.press(action)
      if (mode === "delayed") {
        await app.waitUntil(() => app.requests().filter(r => r.url.endsWith("/sessions/one")).length > 1)
        await app.press("id:remove-side-provider")
      }
      await app.waitUntil(() => app.enabled(question))
      expect(posts(app).length).toBe(0)
      expect(app.shows(hint)).toBe(true)
      expect(app.enabled(submit)).toBe(false)
      expect(app.enabled(retry)).toBe(false)
      expect(app.value(question)).toBe("Keep question")
      expect(app.shows("id:side-acknowledge")).toBe(false)
    })

test("an imported running side turn can still be stopped without its old model", async () => {
  const app = await visit("running")
  // Observe an actual running-turn poll. Its pending read disables Stop,
  // so keep the next poll out of the interval between checking and pressing.
  const reads = () => app.requests().filter(r => r.method === "GET" && r.url.endsWith("/sessions/one/side-chat")).length
  const initial = reads()
  await app.clock!.fastForward(1501)
  await app.waitUntil(() => reads() > initial && app.enabled(submit))
  await app.press(submit)
  await app.waitUntil(() => app.enabled(question))
  expect(posts(app).length).toBe(1)
  expect(posts(app)[0].url.endsWith("/runs/failed/stop")).toBe(true)
  expect(app.shows(hint)).toBe(true)
  expect(app.enabled(retry)).toBe(false)
})

for (const mode of ["available", "new"] as const)
  test("an imported side chat can use an available model or start fresh · " + mode, async () => {
    const app = await visit(mode)
    await app.waitUntil(() => app.enabled(submit))
    expect(app.shows(hint)).toBe(false)
    await app.press(submit)
    await app.waitFor("id:side-acknowledge")
    expect(posts(app).length).toBe(1)
    expect(JSON.parse(posts(app)[0].body!).model).toBe(undefined)
    expect(app.value(question)).toBe("Keep question")
    if (mode === "available") {
      await app.press("id:remove-side-provider")
      expect(app.shows(hint)).toBe(true)
      expect(app.enabled(submit)).toBe(false)
      await app.press("id:side-acknowledge")
      await app.press("id:confirm")
      expect(app.shows("id:side-acknowledge")).toBe(false)
      expect(app.value(question)).toBe("Keep question")
      expect(posts(app).length).toBe(1)
    }
  })

test("a different available provider on readback requires a new decision", async () => {
  const app = await visit("rerouted")
  await app.press(submit)
  await app.waitUntil(() => app.enabled(question))
  expect(posts(app).length).toBe(0)
  expect(app.shows("id:side-acknowledge")).toBe(false)
  expect(app.value(question)).toBe("Keep question")
})

for (const [locale, allowed, blocked] of [
  ["zh-CN", "查看并引用", "无法发送或重试"],
  ["en-US", "read and quote", "can’t send or retry"],
  ["zh-TW", "查閱並引用", "無法傳送或重試"],
  ["ja-JP", "閲覧と引用", "送信や再試行ができません"],
  ["fr-FR", "lire et citer", "ni envoyer ni réessayer"],
  ["hi-IN", "उद्धृत", "दोबारा कोशिश करना संभव नहीं है"],
]) {
  test("compact imported side chat explains a missing provider and model · " + locale, async () => {
    const app = await visit("missing", locale)
    await app.setViewport(360, 1100)
    const message = app.texts(hint).join("")
    expect(message.includes(allowed) && message.includes(blocked)).toBe(true)
    expect(app.shows("text:old / sample")).toBe(true)
    for (const id of [hint, submit, retry]) {
      const frame = app.layout(id)!
      expect(frame.width > 0 && frame.x >= 0 && frame.x + frame.width <= 360).toBe(true)
    }
    expect(app.enabled(submit)).toBe(false)
    expect(app.enabled(retry)).toBe(false)
    expect(posts(app).length).toBe(0)
  })
}
