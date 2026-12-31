import { test, open, expect, type App, type OpenOptions } from "nsh/test"

const api = "http://127.0.0.1:19321/api/v1/metrics/"
const day = new Date().toISOString().slice(0, 10)
const first = new Date(Date.parse(day) - 6 * 86400000).toISOString().slice(0, 10)
const range = (date?: string) => "?start_date=" + (date || first) + "&end_date=" + (date || day)
const sessions = (date?: string, model?: string) =>
  api + "sessions" + range(date) + (model ? "&model=" + encodeURIComponent(model) : "") + "&limit=100"
const forwards = (date?: string) => api + "forward/requests" + range(date) + "&limit=50"
const models = (date?: string) => api + "by-model" + range(date)
const trend = api + "v2/timeline?days=7&end_date=" + day
const stamp = (date: string) => date + "T08:00:00Z"
const usage = { total_tokens: 90, prompt_tokens: 80, completion_tokens: 10 }
const chosen = "Lab / A+B?"
const session = {
  session_id: "recent", started_at: stamp(day), model: "B", status: "completed",
  total_rounds: 7, total_token_usage: usage, tool_call_count: 2, tool_breakdown: { Read: 2 },
  message_count: 6, duration_ms: 98,
}
const forward = {
  forward_id: "request-1", started_at: stamp(day), endpoint: "/chat?token=NeverRender",
  model: "API", status_code: 503, error: "NeverRender", duration_ms: 809,
  is_stream: true, token_usage: usage,
}
const modelA = { model: chosen, tokens: usage, sessions: 1, rounds: 2, tool_calls: 2 }
const chat = { total_sessions: 8, total_tokens: usage, total_tool_calls: 20, active_sessions: 1,
  completed_sessions: 3, awaiting_response_sessions: 1, error_sessions: 2, cancelled_sessions: 1 }
type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
const routes: Routes = {
  [api + "v2/summary" + range()]: { body: {
    chat, forward: { total_requests: 4, failed_requests: 1, successful_requests: 3 },
    combined: { total_tokens: 700, total_requests: 12, total_success: 6, total_errors: 4, success_rate: 60 },
  } },
  [trend]: { body: [
    { date: first, chat_sessions: 0, forward_requests: 0, chat_tokens: 0, forward_tokens: 0 },
    { date: day, chat_sessions: 8, forward_requests: 4, chat_tokens: 90, forward_tokens: 610 },
  ] },
  [models()]: { body: [modelA] },
  [sessions()]: { body: [session, { ...session, session_id: "cancel", status: "cancelled" }] },
  [forwards()]: { body: [forward, { ...forward, forward_id: "progress", status: "pending" }] },
}
const words = (a: App) => a.texts().join(" ")
async function panel(extra: Routes = {}, locale = "zh-CN", width = 1000, clock?: OpenOptions["clock"]) {
  const app = await open("./RuntimeFixture.tsx", { platform: "macos", width, height: 930, clock,
    storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
    network: { ...routes, ...extra } })
  await app.press("id:metrics")
  expect(app.requests().length).toBe(0)
  await app.press("id:owner")
  await app.waitFor("id:metric-dashboard")
  return app
}

test("daily totals, success details and recent issues use different denominators", async () => {
  const a = await panel()
  expect(words(a).includes("日均 100")).toBe(true)
  expect(words(a).includes("每次会话 2.5 次")).toBe(true)
  expect(words(a).includes("60.0%")).toBe(true)
  await a.press("id:metric-success")
  await a.waitFor("id:confirm")
  expect(words(a).includes("失败的会话")).toBe(true)
  expect(words(a).includes("待回应")).toBe(true)
  expect(a.shows("id:metric-issue-0")).toBe(true)
  expect(a.shows("id:metric-issue-1")).toBe(true)
  expect(a.shows("id:metric-issue-2")).toBe(false)
  expect(words(a).includes("NeverRender")).toBe(false)
  await a.keyboard.press("escape")
  expect(a.requests().every(r => r.method === "GET")).toBe(true)
})

test("requests and tokens switch locally and drill into the picked day and encoded model", async () => {
  const onDay = { ...session, model: chosen, session_id: "on-day", started_at: stamp(first) }
  const a = await panel({
    [models(first)]: { body: [modelA] },
    [sessions(first)]: { body: [onDay] },
    [forwards(first)]: { body: [] },
    [sessions(first, chosen)]: { body: [{ ...onDay, session_id: "by-model" }] },
  })
  expect(a.shows("id:metric-requests")).toBe(true)
  await a.press("id:metric-requests")
  await a.press("id:token-table")
  expect(a.texts().some(s => s.includes("合计 12") && s.includes("会话 8"))).toBe(true)
  await a.press("id:metric-day-0")
  await a.waitUntil(() => words(a).includes("on-day"))
  expect(words(a).includes("recent")).toBe(false)
  await a.press("id:metric-model-0")
  await a.waitFor("id:metric-model-sessions")
  expect(words(a).includes("会话 Token 占比")).toBe(true)
  await a.press("id:metric-model-sessions")
  await a.waitUntil(() => words(a).includes("by-model"))
  for (const url of [models(first), sessions(first), forwards(first), sessions(first, chosen)])
    expect(a.requests().filter(r => r.url === url).length).toBe(1)
  await a.press("id:metric-forward")
  expect(a.shows("id:metric-clear-model")).toBe(false)
  await a.press("id:metric-clear-day")
  await a.waitFor("id:metric-request-0")
  expect(a.requests().every(r => r.method === "GET")).toBe(true)
})

test("mixed forward status, pagination and sanitized request details survive a legacy host", async () => {
  const requests = Array.from({ length: 7 }, (_, i) => ({ ...forward, forward_id: "fr-" + i,
    status: i === 0 ? undefined : i === 1 ? "pending" : "success" }))
  const a = await panel({ [forwards()]: { body: requests } })
  expect(a.shows("id:metric-forward")).toBe(true)
  await a.press("id:metric-forward")
  await a.press("id:metric-next")
  expect(a.shows("id:metric-request-2")).toBe(false)
  await a.press("id:metric-issues")
  expect(a.shows("id:metric-request-1")).toBe(false)
  await a.press("id:metric-request-0")
  expect(words(a).includes("fr-0")).toBe(true)
  expect(words(a).includes("503")).toBe(true)
  expect(words(a).includes("NeverRender")).toBe(false)
  await a.keyboard.press("escape")
  expect(a.shows("id:metric-next")).toBe(false)
})

// AppKit cannot simulate an active app. In that runner, start a manual
// read first, open the detail, then release the pending response. The default
// runner drives the real 30-second timer with the detail open throughout.
async function refreshingDetail(endpoint: string, reply: (index: number) => { body?: object[]; status?: number }) {
  let loads = 0, manual = false, gate: Promise<void> | undefined, release: () => void
  const a = await panel({
    [sessions()]: { body: [] },
    [endpoint]: async () => {
      const n = ++loads
      await gate
      return reply(n)
    },
  }, "zh-CN", 1000, { time: Date.parse(stamp(day)) })
  try {
    await a.setLifecycle("active")
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error
    manual = true
  }
  async function prepare() {
    if (!manual) return
    const before = loads
    gate = new Promise(resolve => { release = resolve })
    await a.waitUntil(() => a.enabled("id:runtime-refresh"))
    await a.press("id:runtime-refresh")
    await a.waitUntil(() => loads > before)
  }
  async function finish() {
    if (manual) release()
    else await a.clock!.fastForward(30_001)
  }
  await prepare()
  return { a, prepare, finish, manual, loads: () => loads }
}

for (const path of ["recent", "issues"]) {
  test("live detail follows a completed forward after refresh · " + path, async () => {
    const head = { ...forward, status: path === "issues" ? "failed" : "pending",
      status_code: path === "issues" ? 503 : undefined, error: undefined, duration_ms: 171 }
    const done = { ...head, status: "success", status_code: 204, duration_ms: 349 }
    const { a, finish, loads } = await refreshingDetail(forwards(), n => ({
      body: n === 1 ? [head] : [{ ...done, forward_id: "other", duration_ms: 877 }, done],
    }))
    await a.press(path === "issues" ? "id:metric-success" : "id:metric-forward")
    const openDetail = path === "issues" ? "id:metric-issue-0" : "id:metric-request-0"
    await a.waitFor(openDetail)
    await a.press(openDetail)
    await a.waitUntil(() => words(a).includes("request-1") && words(a).includes("171 ms"))
    await finish()
    await a.waitUntil(() => loads() >= 2 && words(a).includes("349 ms"))
    expect(a.shows("id:confirm")).toBe(true)
    expect(words(a).includes("request-1")).toBe(true)
    expect(words(a).includes("171 ms")).toBe(false)
    expect(words(a).includes("204")).toBe(true)
    expect(words(a).includes("NeverRender")).toBe(false)
    await a.keyboard.press("escape")
    expect(a.requests().every(r => r.method === "GET")).toBe(true)
  })
}

for (const replacement of ["model", "missing", "reused", "duplicate"]) {
  test("live detail never reopens after a refresh removes its unique match · " + replacement, async () => {
    const changed = { ...forward, model: "Alternate", started_at: stamp(first) }
    const rows = replacement === "reused" ? [changed] : replacement === "duplicate"
      ? [forward, { ...forward, model: "Alternate" }] : [{ ...changed, forward_id: "other" }]
    const byModel = replacement === "model"
    const { a, prepare, finish, loads } = await refreshingDetail(byModel ? models() : forwards(), n =>
      byModel ? { body: [n === 2 ? { ...modelA, model: "Alternate" } : modelA] }
        : { body: n === 2 ? rows : [forward] })
    if (!byModel) await a.press("id:metric-forward")
    const openDetail = byModel ? "id:metric-model-0" : "id:metric-request-0"
    await a.waitFor(openDetail)
    await a.press(openDetail)
    await a.waitFor("id:confirm")
    await finish()
    await a.waitUntil(() => loads() >= 2 && words(a).includes("Alternate"))
    expect(a.count("id:confirm")).toBe(0)
    await prepare()
    await finish()
    await a.waitUntil(() => loads() >= 3 && !words(a).includes("Alternate"))
    expect(a.count("id:confirm")).toBe(0)
    await a.press(openDetail)
    await a.waitFor("id:confirm")
    await a.keyboard.press("escape")
  })
}

for (const kind of ["model", "forward"]) {
  test("live detail marks a temporary failure and removes the warning on recovery · " + kind, async () => {
    const byModel = kind === "model"
    const { a, prepare, finish, loads, manual } = await refreshingDetail(byModel ? models() : forwards(), n =>
      n === 2 ? { status: 503 } : { body: byModel ? [modelA] : [forward] })
    if (!byModel) await a.press("id:metric-forward")
    const action = byModel ? "id:metric-model-0" : "id:metric-request-0"
    await a.waitFor(action)
    await a.press(action)
    await a.waitFor("id:confirm")
    expect(a.count("id:metric-detail-stale")).toBe(0)
    await finish()
    await a.waitFor("id:metric-detail-stale")
    expect(a.shows("id:confirm")).toBe(true)
    if (manual) {
      await a.keyboard.press("escape")
      await prepare()
      await a.press(action)
      await a.waitFor("id:metric-detail-stale")
    }
    await finish()
    await a.waitUntil(() => loads() >= 3 && !a.count("id:metric-detail-stale"))
    expect(a.shows("id:confirm")).toBe(true)
    expect(words(a).includes(byModel ? chosen : "request-1")).toBe(true)
    await a.keyboard.press("escape")
  })
}

test("a denied refresh clears both the previous summary and records", async () => {
  let allowed = true
  const a = await panel({ [sessions()]: () => allowed ? { body: [session] } : { status: 403 } })
  expect(words(a).includes("recent")).toBe(true)
  allowed = false
  await a.press("id:runtime-refresh")
  await a.waitUntil(() => a.enabled("id:runtime-refresh"))
  expect(words(a).includes("recent")).toBe(false)
  expect(a.shows("id:metric-dashboard")).toBe(false)
})

test("a late scoped page cannot replace a second day or a cleared range", async () => {
  const a = await panel({
    [sessions(first)]: { body: [{ ...session, started_at: stamp(first), session_id: "OldDay" }], delay: 950 },
    [sessions(day)]: { body: [{ ...session, session_id: "NewDay" }] },
    [models(first)]: { body: [modelA], delay: 950 },
    [models(day)]: { body: [{ ...modelA, model: "Current" }] },
    [forwards(first)]: { body: [], delay: 950 },
    [forwards(day)]: { body: [forward] },
  })
  await a.press("id:token-table")
  await a.press("id:metric-day-0")
  await a.waitUntil(() => a.requests().some(r => r.url === sessions(first)))
  expect(words(a).includes("recent")).toBe(false)
  await a.press("id:metric-day-1")
  await a.waitUntil(() => words(a).includes("NewDay"))
  await a.wait(1150)
  expect(words(a).includes("OldDay")).toBe(false)
  expect(words(a).includes("Current")).toBe(true)
  expect(words(a).includes("NewDay")).toBe(true)
  await a.press("id:metric-clear-day")
  expect(words(a).includes("recent")).toBe(true)
  expect(words(a).includes("NewDay")).toBe(false)
})

for (const wrong of ["day", "model", "transport"]) {
  test("a scoped read rejects an unrelated or unavailable " + wrong, async () => {
    const a = await panel({ [sessions(undefined, chosen)]: wrong === "transport" ? { status: 503 } : { body: [{
      ...session, model: wrong === "model" ? "C" : chosen, session_id: "Unrelated",
      started_at: wrong === "day" ? "2001-07-01T08:00:00Z" : stamp(day),
    }] } })
    // Other sections are already unavailable while this model's records load.
    const unavailable = a.count("text:数据暂不可用")
    await a.press("id:metric-model-0")
    await a.waitFor("id:metric-model-sessions")
    await a.press("id:metric-model-sessions")
    await a.waitUntil(() => a.shows("id:metric-clear-model") && a.count("text:数据暂不可用") > unavailable &&
      a.requests().some(r => r.method === "GET" && r.url === sessions(undefined, chosen)))
    expect(words(a).includes("recent") || words(a).includes("Unrelated")).toBe(false)
    expect(a.shows("id:metric-session-0")).toBe(false)
    await a.press("id:metric-clear-model")
    expect(words(a).includes("recent")).toBe(true)
  })
}

test("refresh retains a marked stale section only for the same period and excludes stale issues", async () => {
  let live = true
  const a = await panel({ [sessions()]: () => live ? { body: [{ ...session, status: "error" }] } : { status: 503 } })
  live = false
  await a.press("id:runtime-refresh")
  await a.waitUntil(() => words(a).includes("显示此前加载的数据"))
  expect(words(a).includes("recent")).toBe(true)
  await a.press("id:metric-success")
  await a.waitFor("id:confirm")
  expect(words(a).includes("异常列表可能不完整")).toBe(true)
  expect(a.shows("id:metric-issue-1")).toBe(false)
  await a.keyboard.press("escape")
  await a.press("id:runtime-period")
  await a.press("text:最近 30 天")
  await a.waitUntil(() => a.shows("id:runtime-message"))
  expect(a.shows("id:metric-dashboard")).toBe(false)
  expect(words(a).includes("recent")).toBe(false)
})

test("an explicit denial during drilldown removes stale metrics and late results", async () => {
  const a = await panel({
    [sessions(first)]: { status: 403, delay: 140 },
    [models(first)]: { body: [{ ...modelA, model: "LateResult" }], delay: 420 },
  })
  await a.press("id:token-table")
  await a.press("id:metric-day-0")
  await a.waitUntil(() => !a.shows("id:metric-dashboard"))
  await a.wait(450)
  expect(words(a).includes("recent") || words(a).includes("LateResult")).toBe(false)
})

test("the Host denial also invalidates an already open session inspector", async () => {
  const a = await panel({ [api + "sessions/recent"]: { status: 401, delay: 1400 } })
  await a.press("id:metric-session-0")
  await a.waitFor("id:confirm")
  await a.waitUntil(() => !a.shows("id:metric-dashboard"))
  expect(a.shows("id:confirm")).toBe(false)
  expect(words(a).includes("recent")).toBe(false)
})

test("a session summary and tool counts survive an older Host without round details", async () => {
  const a = await panel({ [api + "sessions/recent"]: { status: 404 } })
  await a.press("id:metric-session-0")
  await a.waitFor("text:Read · 2")
  expect(words(a).includes("消息数量 6")).toBe(true)
  expect(words(a).includes("NeverRender")).toBe(false)
})

test("a click on the chart drills into a day without automatic reads on hover", async () => {
  const a = await panel()
  const prefix = api + "sessions?"
  await a.hover("id:token-plot")
  expect(a.requests().filter(r => r.url.startsWith(prefix)).length).toBe(1)
  await a.press("id:token-plot")
  await a.waitUntil(() => a.requests().filter(r => r.url.startsWith(prefix)).length > 1)
  expect(a.shows("id:metric-clear-day")).toBe(true)
})

test("a focused chart previews with arrows, commits once with Enter and releases date inputs", async () => {
  const a = await panel()
  await a.press("id:metric-chart-day")
  await a.waitFor("id:metric-clear-day")
  const selectedFirst = a.requests().some(r => r.url === sessions(first))
  const next = selectedFirst ? day : first
  const preview = () => [first, day].find(date => a.texts().some(t => t.startsWith(date + "  会话")))
  const reads = () => a.requests().filter(r => r.url === sessions(next)).length
  await a.keyboard.press(selectedFirst ? "right" : "left")
  await a.waitUntil(() => preview() === next)
  expect(reads()).toBe(0)
  await a.keyboard.press("enter")
  await a.waitUntil(() => reads() === 1)
  await a.clear("id:metric-start")
  await a.type("id:metric-start", "202")
  const before = preview()
  await a.keyboard.press(before === first ? "right" : "left")
  expect(preview()).toBe(before)
  expect(reads()).toBe(1)
})

for (const [locale, recent, detail] of [
  ["zh-CN", "最近记录", "转发请求详情"], ["en-US", "Recent records", "Forward request details"],
  ["zh-TW", "最近記錄", "轉送請求詳細資料"], ["ja-JP", "最近の記録", "転送リクエストの詳細"],
  ["fr-FR", "Activité récente", "Détails de la requête transférée"], ["hi-IN", "हाल के रिकॉर्ड", "फ़ॉरवर्ड अनुरोध का विवरण"],
]) test("narrow usage views and the request inspector use " + locale, async () => {
  const a = await panel({}, locale, 520)
  expect(words(a).includes(recent)).toBe(true)
  await a.press("id:metric-forward")
  await a.press("id:metric-request-0")
  await a.waitUntil(() => words(a).includes(detail))
  expect(words(a).includes("NeverRender")).toBe(false)
  expect(a.layout("id:confirm")?.clipped).toBe(false)
  await a.keyboard.press("escape")
  expect(a.shows("id:confirm")).toBe(false)
})

test("a period over a year keeps range totals and caps only the two timeline queries", async () => {
  const long = "?start_date=2024-01-01&end_date=2024-12-31"
  const a = await panel({ [api + "v2/summary" + long]: { body: {
    chat, combined: { total_tokens: 732, total_requests: 12, total_errors: 4, success_rate: 60 },
  } } })
  await a.clear("id:metric-start")
  await a.type("id:metric-start", "2024-01-01")
  await a.clear("id:metric-end")
  await a.type("id:metric-end", "2024-12-31")
  expect(a.enabled("id:metric-apply")).toBe(true)
  await a.press("id:metric-apply")
  await a.waitUntil(() => words(a).includes("日均 2"))
  expect(a.requests().filter(r => r.url.endsWith("timeline?days=365&end_date=2024-12-31")).length).toBe(2)
  expect(a.requests().some(r => r.url.endsWith("sessions" + long + "&limit=100"))).toBe(true)
  expect(words(a).includes("最后 365 天")).toBe(true)
})

test("malformed optional usage does not blank recent records or expose server text", async () => {
  const a = await panel({
    [api + "usage-breakdown" + range()]: { body: { top_core_tools: { raw: "NeverRender" } } },
  })
  expect(words(a).includes("recent")).toBe(true)
  expect(words(a).includes("NeverRender")).toBe(false)
  expect(a.shows("id:metric-session-0")).toBe(true)
})

test("an inspector refuses a reused ID with a different start time", async () => {
  const a = await panel({ [api + "sessions/recent"]: { body: {
    session: { ...session, started_at: stamp(first), model: "AnotherGeneration" }, rounds: [],
  } } })
  await a.press("id:metric-session-0")
  await a.waitFor("id:confirm")
  await a.wait(100)
  expect(words(a).includes("AnotherGeneration")).toBe(false)
  expect(words(a).includes("Read · 2")).toBe(true)
})

test("a transient full refresh failure labels stale content without treating empty sessions as success", async () => {
  let stale = false
  const handlers: Routes = {}
  for (const [url, ok] of Object.entries(routes)) handlers[url] = () => stale ? { status: 503 } : ok as { body: object }
  const a = await panel(handlers)
  stale = true
  await a.press("id:runtime-refresh")
  await a.waitUntil(() => words(a).includes("显示此前加载的数据"))
  expect(words(a).includes("recent")).toBe(true)
  await a.press("id:metric-success")
  await a.waitFor("id:confirm")
  expect(words(a).includes("异常列表可能不完整")).toBe(true)
  expect(words(a).includes("最近记录中没有异常")).toBe(false)
})

test("one selected day reuses the range inventory while model selection fetches only sessions", async () => {
  const a = await panel({
    [sessions(day)]: { body: [session] }, [forwards(day)]: { body: [] }, [models(day)]: { body: [modelA] },
    [api + "v2/timeline?days=1&end_date=" + day]: { body: [{ date: day, chat_sessions: 1, forward_requests: 2, chat_tokens: 8, forward_tokens: 3 }] },
    [sessions(day, chosen)]: { body: [{ ...session, model: chosen, session_id: "matching" }] },
  })
  await a.press("id:runtime-period")
  await a.press("text:今天 (UTC)")
  await a.waitFor("id:token-table")
  await a.press("id:token-table")
  await a.press("id:metric-day-0")
  await a.press("id:metric-model-0")
  await a.waitFor("id:metric-model-sessions")
  await a.press("id:metric-model-sessions")
  await a.waitUntil(() => words(a).includes("matching"))
  for (const url of [sessions(day), models(day), forwards(day), sessions(day, chosen)])
    expect(a.requests().filter(r => r.url === url).length).toBe(1)
})

const after = (date: string) => new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10)
const tomorrow = after(day), shifted = "?start_date=" + after(first) + "&end_date=" + tomorrow
const rolling: Routes = {
  [sessions(first)]: { body: [{ ...session, started_at: stamp(first), session_id: "old-window" }] },
  [models(first)]: { body: [modelA] }, [forwards(first)]: { body: [] },
  [api + "sessions" + shifted + "&limit=100"]: {
    body: [{ ...session, started_at: stamp(tomorrow), session_id: "next-window" }],
  },
}

// AppKit's hidden test window cannot synthesize an active foreground.
// Exercise the same date transition using the explicit refresh there.
async function rollover(a: App, inspector = false) {
  try {
    await a.setLifecycle("active")
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error
    a.clock!.setSystemTime(Date.parse(stamp(tomorrow)))
    await a.press("id:runtime-refresh")
    return
  }
  if (inspector) {
    await a.press("id:metric-model-0")
    await a.waitFor("id:metric-model-sessions")
  }
  await a.clock!.fastForward(30_001)
}

test("UTC rollover clears an expired selection and any inspector open during an automatic refresh", async () => {
  const a = await panel(rolling, "zh-CN", 1000, { time: Date.parse(day + "T23:59:45Z") })
  await a.press("id:token-table")
  await a.press("id:metric-day-0")
  await a.waitUntil(() => words(a).includes("old-window"))
  await rollover(a, true)
  await a.waitUntil(() => a.requests().some(r => r.url.includes(shifted)))
  expect(a.requests().filter(r => r.url === sessions(first)).length).toBe(1)
  expect(a.count("id:metric-model-sessions")).toBe(0)
  expect(a.count("id:metric-clear-day")).toBe(0)
  await a.waitUntil(() => words(a).includes("next-window"))
  expect(a.value("id:metric-start")).toBe(after(first))
  expect(a.value("id:metric-end")).toBe(tomorrow)
})

test("UTC rollover updates the active window without erasing unapplied dates", async () => {
  const a = await panel(rolling, "zh-CN", 1000, { time: Date.parse(day + "T23:59:45Z") })
  await a.clear("id:metric-start")
  await a.type("id:metric-start", "2020-03-04")
  await rollover(a)
  await a.waitUntil(() => words(a).includes("next-window"))
  expect(a.value("id:metric-start")).toBe("2020-03-04")
  expect(a.value("id:metric-end")).toBe(day)
})

test("UTC date validation covers the base session and forward lists on an older host", async () => {
  const a = await panel({
    [sessions(day)]: { body: [{ ...session, started_at: stamp(first), session_id: "wrong-session" }] },
    [forwards(day)]: { body: [{ ...forward, started_at: stamp(first), model: "wrong-forward" }] },
    [models(day)]: { body: [modelA] },
  })
  await a.press("id:runtime-period")
  await a.press("text:今天 (UTC)")
  await a.waitFor("id:metric-forward")
  expect(a.count("id:metric-session-0")).toBe(0)
  await a.press("id:metric-forward")
  expect(a.count("id:metric-request-0")).toBe(0)
})

test("UTC start missing from a legacy row offers its summary but never looks up an unrelated generation", async () => {
  const a = await panel({
    [sessions()]: { body: [{ ...session, started_at: undefined }] },
    [api + "sessions/recent"]: { body: { session: { ...session, model: "UnknownIncarnation" }, rounds: [] } },
  })
  await a.press("id:metric-session-0")
  await a.waitFor("id:confirm")
  expect(a.requests().some(r => r.url === api + "sessions/recent")).toBe(false)
  expect(words(a).includes("UnknownIncarnation")).toBe(false)
  expect(words(a).includes("Read · 2")).toBe(true)
})
