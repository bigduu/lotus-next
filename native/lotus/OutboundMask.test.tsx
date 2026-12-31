import { expect, open, test, type App } from "nsh/test"
import { bootstrap, type Routes } from "./composerHarness"
import { blankActivity, projectActivity } from "./ChatActivity"

const origin = "http://127.0.0.1:19351"
const base = origin + "/api/v1/"
const owner = base + "bootstrap"
const list = base + "bamboo/keyword-masking"
const policy = base + "bamboo/config/sections/model-policy"
const preview = list + "/preview", validate = list + "/validate"
const entry = { pattern: "private-matcher", enabled: true, match_type: "exact" }
const entries = [entry]
const presets = { actions: { email: "mask" }, accounts: [], folder_names: [], strict: false }
const activity = {
  requests: 47, replacements: 81, restored_text: 10, restored_tool_arguments: 5,
  by_category: { EMAIL: 63, MANUAL: 18, private_counter: 4000 },
}
const applied = { state: "applied", published_revision: 6, applied_revision: 6 }
const section = (revision = 6, preset: object = presets, rules = entries) => ({
  revision, status: "healthy",
  data: { patrol_model: "PrivateModel", keyword_masking: { entries: rules, presets_v2: preset } },
})
const summary = { policy_version: 2, entries, provider_runtime: applied, activity }
const coverage = {
  image_pixels: "not_checked", file_bytes: "not_checked", external_tools: "not_checked", protocol_fields: "not_checked",
}
const result = {
  version: 2, source: "draft", matches_published: true, enabled_rules: 1,
  coverage: { scope: "outbound_text", text: "checked", ...coverage }, strict: false, placeholder_scope: "preview",
  text: "[EMAIL_1]", categories: { email: { count: 1, action: "mask" } }, replacements: 1,
  configured_roles: { chat: { provider: "local", model: "a" }, vision: null },
  hold: null, provider_runtime: applied,
}
const has = (a: App, word: string) => a.texts().some(value => value.includes(word))
const writes = (a: App) => a.requests().filter(r => r.method !== "GET")
const posts = (a: App, url: string) => writes(a).filter(r => r.url === url)
const submit = "id:mask-publish", sample = "id:mask-sample", run = "id:mask-preview"
async function screen(routes: Routes = {}, locale = "zh-CN", width = 620, reconnect = "") {
  const a = await open("./CatalogFixture.tsx", {
    width, height: 820, platform: "macos", storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
    host: { params: { reconnect } },
    network: {
      [base + "mcp/servers"]: { body: { servers: [] } }, [owner]: bootstrap,
      [list]: { body: summary }, [policy]: { body: section() },
      ["POST " + preview]: { body: result },
      ["POST " + validate]: { body: { valid: true } },
      ...routes,
    },
  })
  await a.press("id:tab-masking")
  await a.waitUntil(() => a.shows("id:catalog-add") || a.shows("id:catalog-error"))
  return a
}
async function prepare(a: App) {
  await a.press("id:mask-options")
  await a.press("id:mask-strict")
  await a.press(submit)
  await a.waitFor("id:confirm")
}
async function typeSample(a: App, value = "example@example.invalid") {
  await a.press("id:mask-samples")
  await a.type(sample, value)
}

test("outbound policy reads host defaults, activity and runtime separately without exposing rules", async () => {
  const a = await screen()
  expect(a.requests().some(r => r.url === policy)).toBe(true)
  expect(has(a, "策略已加载") && has(a, "版本 6")).toBe(true)
  expect(has(a, "47 次脱敏请求")).toBe(true)
  await a.press("id:mask-counts")
  for (const item of ["63", "81", "10", "5"]) expect(has(a, item)).toBe(true)
  for (const item of ["private_counter", "PrivateModel", "private-matcher"]) expect(has(a, item)).toBe(false)
  expect(writes(a)).toEqual([])
})

for (const invalid of ["version", "rule", "preset", "denied", "malformed"]) {
  test("outbound policy never downgrades " + invalid + " to a writable empty inventory", async () => {
    const a = await screen({
      [list]: { body: invalid === "version" ? { ...summary, policy_version: 9 }
        : invalid === "rule" ? { entries: [{ ...entry, future_field: "private-matcher" }] } : summary },
      [policy]: invalid === "denied" ? { status: 403 } : { body: invalid === "malformed"
        ? { ...section(), status: "degraded" } : section(6, { ...presets, unknown: true }) },
    })
    expect(a.shows("id:catalog-add") || a.shows(submit)).toBe(false)
    expect(a.shows("id:catalog-error")).toBe(true)
    expect(writes(a)).toEqual([])
  })
}

test("outbound policy skips misleading activity and never reports an unrelated publication as applied", async () => {
  const a = await screen({ [list]: { body: { ...summary,
    provider_runtime: { ...applied, published_revision: 5, applied_revision: 5 }, activity: { ...activity, requests: -1 },
  } } })
  expect(has(a, "生效范围未知") && has(a, "暂未提供脱敏统计")).toBe(true)
  await a.press("id:mask-options")
  expect(a.shows("id:mask-restore_replies")).toBe(false)
  expect(a.shows("id:mask-strict")).toBe(true)
})

test("outbound policy commits only after review with CAS and checks for runtime pending", async () => {
  let submitted = false
  const next = { ...presets, strict: true, restore_replies: true }
  const a = await screen({
    [policy]: () => ({ body: submitted ? section(7, next) : section() }),
    [list]: () => ({ body: submitted ? { ...summary, provider_runtime: { ...applied, state: "pending", published_revision: 7 } } : summary }),
    ["PUT " + policy]: () => { submitted = true; return { body: section(7, next) } },
  })
  await typeSample(a)
  await a.press("id:mask-samples")
  await a.press("id:mask-options")
  await a.press("id:mask-restore_replies")
  await a.press("id:mask-strict")
  await a.press(submit)
  expect(writes(a)).toEqual([])
  await a.press("id:confirm")
  await a.waitUntil(() => submitted && !a.shows("id:confirm") && has(a, "尚未确认加载"))
  expect(writes(a).map(r => [r.method, r.url])).toEqual([["POST", validate], ["PUT", policy]])
  expect(JSON.parse(writes(a)[1].body!)).toEqual({ expected_revision: 6, data: section(7, next).data })
  expect(JSON.stringify(writes(a)).includes("example@example.invalid")).toBe(false)
  expect(JSON.stringify(a.storage()).includes("example@example.invalid")).toBe(false)
  expect(has(a, "策略已加载")).toBe(false)
})

for (const cause of ["revision", "content", "version", "owner", "invalid"]) {
  test("outbound policy aborts confirmation after changed " + cause, async () => {
    let checked = false
    const a = await screen({
      [policy]: () => ({ body: checked && cause === "revision" ? section(8)
        : checked && cause === "content" ? section(6, { ...presets, strict: true }) : section() }),
      [list]: () => ({ body: checked && cause === "version" ? { entries } : summary }),
      [owner]: () => checked && cause === "owner" ? { status: 403 } : bootstrap,
      ["POST " + validate]: () => { checked = true; return { body: { valid: cause !== "invalid", errors: ["private-matcher"] } } },
    })
    await prepare(a)
    await a.press("id:confirm")
    await a.waitFor("id:catalog-error")
    expect(writes(a).map(r => r.url)).toEqual([validate])
    expect(has(a, "private-matcher")).toBe(false)
    if (cause === "owner") expect(a.shows("id:catalog-add") || a.shows(submit)).toBe(false)
    else expect(a.shows("text:待保存")).toBe(true)
  })
}

for (const response of ["lost", "wrong", "revoked"]) {
  test("outbound policy handles a " + response + " receipt without replaying a PUT", async () => {
    let submitted = false
    const a = await screen({
      [owner]: () => response === "revoked" && submitted ? { status: 401 } : bootstrap,
      ["PUT " + policy]: () => {
        submitted = true
        return response === "lost" ? { status: 503 } : { body: section(7, { ...presets, strict: response === "revoked" }) }
      },
    })
    await prepare(a)
    await a.press("id:confirm")
    await a.waitFor("id:catalog-error")
    expect(posts(a, policy).length).toBe(1)
    expect(a.shows("id:confirm")).toBe(false)
    if (response === "revoked") expect(a.shows("id:catalog-add") || a.shows(submit)).toBe(false)
    else expect(a.enabled(submit)).toBe(false)
  })
}

test("outbound policy previews media explicitly without writing, and invalidates old results on edits", async () => {
  const a = await screen()
  await typeSample(a)
  expect(writes(a)).toEqual([])
  await a.press("id:mask-media")
  await a.press(run)
  await a.waitFor("id:mask-result")
  expect(has(a, "[EMAIL_1]") && has(a, "local / a")).toBe(true)
  expect(JSON.parse(posts(a, preview)[0].body!)).toEqual({
    version: 2, entries, presets_v2: presets, text: "example@example.invalid", has_media: true,
  })
  await a.type(sample, " changed")
  expect(a.shows("id:mask-result")).toBe(false)
  expect(writes(a).length).toBe(1)
  expect(JSON.stringify(a.storage()).includes("example@example.invalid")).toBe(false)
})

for (const change of ["edit", "host", "owner", "invalid"]) {
  test("outbound policy rejects an obsolete preview after " + change, async () => {
    let checked = false
    const a = await screen({
      ["POST " + preview]: () => {
        checked = true
        return { delay: 580, body: change === "invalid" ? { ...result, categories: {} } : result }
      },
      [owner]: () => checked && change === "owner" ? { status: 401 } : bootstrap,
      [owner.replace("19351", "19352")]: bootstrap,
      [list.replace("19351", "19352")]: { body: { entries: [] } },
    })
    await typeSample(a)
    await a.press(run)
    await a.waitUntil(() => checked)
    if (change === "edit") { await a.clear(sample); await a.type(sample, "example@example.invalid") }
    if (change === "host") await a.press("id:switch-host")
    await a.wait(760)
    expect(a.shows("id:mask-result") || has(a, "[EMAIL_1]")).toBe(false)
    expect(writes(a).map(r => r.url)).toEqual([preview])
    if (change === "host" || change === "owner") expect(a.shows(sample)).toBe(false)
    if (change === "invalid") expect(has(a, "未返回可用的预览")).toBe(true)
  })
}

test("outbound policy uses manual preview and rechecks the complete legacy list", async () => {
  let rules = entries
  let readingBack = false, release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const a = await screen({
    [list]: async () => {
      if (rules !== entries) {
        readingBack = true
        await hold
      }
      return { body: { entries: rules } }
    },
    ["POST " + preview]: { body: {
      ...result, version: 1, text: "[MASKED]", coverage: { ...coverage, scope: "manual_text" },
    } },
    ["POST " + list]: r => { rules = JSON.parse(r.body!); return { body: { entries: rules } } },
  })
  expect(a.shows("id:mask-options")).toBe(false)
  await typeSample(a, "private-matcher")
  await a.press(run)
  await a.waitFor("id:mask-result")
  expect(JSON.parse(posts(a, preview)[0].body!)).toEqual({ text: "private-matcher", entries })
  await a.press("id:mask-samples")
  await a.press("id:catalog-add")
  await a.type("id:catalog-pattern", "another")
  await a.press("id:catalog-save")
  try {
    await a.press("id:confirm")
    await a.waitUntil(() => readingBack)
    // The draft count already includes the new rule before the host confirms it.
    await a.waitFor("text:规则 2")
    expect(has(a, "规则已保存，尚未确认生效")).toBe(false)
    expect(posts(a, list).length).toBe(1)
  } finally {
    release()
  }
  await a.waitUntil(() => has(a, "规则已保存，尚未确认生效"))
  expect(a.shows("text:规则 2")).toBe(true)
  expect(posts(a, list).length).toBe(1)
  expect(a.requests().some(r => r.url === policy)).toBe(false)
})

for (const boundary of ["account", "server"]) {
  test("outbound policy scopes previews to an unchanged " + boundary, async () => {
    let version = "2026.12.41"
    const a = await screen({
      [owner]: () => ({ body: { ...bootstrap.body, server: { product: "bamboo", version } } }),
    }, "zh-CN", 650, "manual")
    await typeSample(a)
    if (boundary === "account") {
      await a.press("id:catalog-reconnect")
      await a.waitFor("text:replaced")
      expect(a.shows(run)).toBe(false)
    } else {
      version = "2026.12.42"
      await a.press(run)
    }
    await a.waitFor("id:catalog-error")
    expect(a.shows(sample) || a.shows(submit)).toBe(false)
    expect(writes(a)).toEqual([])
  })
}

test("outbound policy withdraws an existing preview and private samples before another login can read them", async () => {
  const a = await screen({}, "zh-CN", 650, "manual")
  await typeSample(a)
  await a.press(run)
  await a.waitFor("id:mask-result")
  await a.press("id:catalog-reconnect")
  await a.waitFor("text:replaced")
  expect(a.shows("id:mask-result") || a.shows(sample)).toBe(false)
  await a.press("id:catalog-refresh")
  await a.waitFor("id:mask-samples")
  await a.press("id:mask-samples")
  await a.waitFor(sample)
  expect(a.value(sample)).toBe("")
  expect(a.shows("id:mask-result")).toBe(false)
  expect(writes(a).length).toBe(1)
})

test("outbound policy preserves unsaved restoration through a refresh failure and clears it on denial", async () => {
  let status = 200
  const a = await screen({ [list]: () => status === 200 ? { body: summary } : { status } })
  await a.press("id:mask-options")
  await a.press("id:mask-restore_replies")
  status = 503
  await a.press("id:mask-refresh")
  await a.waitFor("id:catalog-error")
  expect(has(a, "暂未提供脱敏统计") && a.shows("id:mask-restore_replies") && a.enabled(submit)).toBe(true)
  status = 200
  await a.press("id:mask-refresh")
  await a.waitFor("id:mask-counts")
  await a.press(submit)
  await a.waitFor("id:confirm")
  expect(has(a, "回复和历史记录可能显示原文")).toBe(true)
  await a.press("id:cancel")
  status = 403
  await a.press("id:mask-refresh")
  await a.waitFor("id:catalog-error")
  expect(a.shows("id:mask-counts") || a.shows(submit) || a.shows("id:mask-restore_replies")).toBe(false)
  expect(writes(a)).toEqual([])
})

test("outbound policy does not truncate a multibyte suffix or preview invalid account names", async () => {
  const a = await screen()
  await typeSample(a, "例".repeat(1366))
  expect(a.enabled(run)).toBe(false)
  expect(has(a, "4096")).toBe(true)
  await a.clear(sample)
  await a.type(sample, "sample")
  expect(a.enabled(run)).toBe(true)
  await a.press("id:mask-samples")
  await a.press("id:mask-options")
  await a.type("id:mask-accounts", "bad/name")
  expect(a.enabled(submit)).toBe(false)
  await a.press("id:mask-samples")
  expect(a.enabled(run)).toBe(false)
  expect(writes(a)).toEqual([])
})

test("outbound policy edits stage private rules and preset choices, without publishing on cancel", async () => {
  let next = section()
  const a = await screen({
    [policy]: () => ({ body: next }),
    [list]: () => ({ body: { ...summary, entries: next.data.keyword_masking.entries,
      provider_runtime: { ...applied, published_revision: next.revision, applied_revision: next.revision } } }),
    ["PUT " + policy]: r => {
      const payload = JSON.parse(r.body!)
      next = section(7, payload.data.keyword_masking.presets_v2, payload.data.keyword_masking.entries)
      return { body: next }
    },
  })
  await a.press("id:catalog-card-0")
  await a.press("id:catalog-action-edit")
  await a.press("id:mask-enabled")
  expect(a.shows("text:待保存")).toBe(true)
  await a.press("id:mask-stage")
  await a.press("id:mask-options")
  await a.press("id:mask-rule-email")
  await a.press("role:option[阻止发送]")
  await a.press("id:mask-options")
  await a.press(submit)
  await a.waitFor("id:confirm")
  expect(has(a, "private-matcher") || has(a, "PrivateModel")).toBe(false)
  await a.press("id:cancel")
  expect(writes(a)).toEqual([])
  await a.press(submit)
  await a.press("id:confirm")
  await a.waitUntil(() => has(a, "版本 7"))
  expect(posts(a, policy).length).toBe(1)
  expect(next.data).toEqual(section(7, { ...presets, actions: { email: "block" } }, [{ ...entry, enabled: false }]).data)
  expect(has(a, "规则已保存，尚未确认生效")).toBe(false)
})

test("outbound policy forgets both preview and editor when the page changes before the write", async () => {
  const a = await screen({
    [list.replace("19351", "19352")]: { body: { entries: [] } },
    [owner.replace("19351", "19352")]: bootstrap,
  })
  await typeSample(a)
  await a.press("id:mask-samples")
  await a.press("id:queue-host")
  await prepare(a)
  await a.press("id:confirm")
  await a.waitUntil(() => has(a, "19352") && a.shows("id:catalog-add"))
  expect(writes(a)).toEqual([])
  expect(a.shows("id:confirm") || a.shows("id:mask-options")).toBe(false)
  await a.press("id:mask-samples")
  expect(a.value(sample)).toBe("")
})

test("simple owner can inspect protection without silently switching to advanced or writing", async () => {
  const a = await open("./App.tsx", {
    platform: "macos", width: 1060, height: 800,
    storage: { "lotus.backend": origin, "lotus.preferences.v1": JSON.stringify({ advanced: false }) },
    network: {
      [owner]: bootstrap, [list]: { body: summary }, [policy]: { body: section() },
      [base + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [], total: 0 } },
      [base + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [origin + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
    },
  })
  await a.waitFor("id:show-settings")
  await a.press("id:show-settings")
  await a.waitFor("id:tab-masking")
  await a.press("id:tab-masking")
  await a.waitFor("id:mask-advanced")
  expect(a.shows(submit) || a.shows("id:catalog-add") || a.shows("id:mask-samples")).toBe(false)
  await a.press("id:mask-options")
  expect(a.enabled("id:mask-strict")).toBe(false)
  expect(a.shows("id:mask-accounts")).toBe(false)
  await a.press("id:mask-advanced")
  await a.waitFor("id:catalog-add")
  expect(a.enabled("id:mask-strict")).toBe(true)
  expect(writes(a)).toEqual([])
})

for (const [locale, title] of [
  ["zh-CN", "策略已加载"], ["en-US", "Policy loaded"], ["zh-TW", "已載入原則"],
  ["ja-JP", "ポリシーを読み込みました"], ["fr-FR", "Politique chargée"], ["hi-IN", "नीति लोड हुई"],
]) {
  test("outbound policy exposes narrow localized status and checks · " + locale, async () => {
    const a = await screen({}, locale, 420)
    expect(has(a, title)).toBe(true)
    await a.press("id:mask-samples")
    await a.press("id:mask-try")
    expect(a.enabled(run)).toBe(true)
    expect(has(a, "{{")).toBe(false)
    expect(writes(a)).toEqual([])
  })
}

test("outbound policy accepts dispatch evidence only for the observed session, run and fresh sequence", () => {
  const receive = (seq: number, event: unknown) => { value = projectActivity("s", value, { ch: "agent.s", seq, event }) }
  let value = blankActivity()
  const status = { type: "image_request_status", run_id: "r", session_id: "s", chat: "held", vision: "attempted" }
  receive(1, status)
  expect(value.image?.status === undefined).toBe(true)
  receive(2, { type: "execution_started", session_id: "s", run_id: "r" })
  for (const event of [{ ...status, run_id: "other" }, { ...status, session_id: "other" }, { ...status, chat: "failed" }])
    receive(3, event)
  expect(value.image?.status === undefined).toBe(true)
  receive(5, { ...status, private: "never-store" })
  expect(value.image?.status).toEqual({ chat: "held", vision: "attempted" })
  expect(JSON.stringify(value).includes("never-store")).toBe(false)
  receive(4, { ...status, chat: "attempted" })
  expect(value.image?.status.chat).toBe("held")
  value = projectActivity("s", value, { ch: "agent.s", seq: 6, control: { type: "terminal" } })
  expect(value.image?.status.chat).toBe("held")
  receive(7, { type: "execution_started", session_id: "s", run_id: "new" })
  expect(value.image?.status === undefined).toBe(true)
})
