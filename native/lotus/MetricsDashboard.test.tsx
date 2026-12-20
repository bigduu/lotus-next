import { test, open, expect, type OpenOptions } from "nsh/test"

const base = "http://127.0.0.1:19321/api/v1/"
const today = new Date().toISOString().slice(0, 10),
  first = new Date(Date.parse(today) - 6 * 86400000).toISOString().slice(0, 10)
const range = "?start_date=" + first + "&end_date=" + today,
  daily = "?days=7&end_date=" + today
const metric = base + "metrics/",
  sweep = base + "agent/metrics/compression-threshold-sweep?startDate=" + first + "&endDate=" + today
type Mock = Exclude<NonNullable<OpenOptions["network"]>, string>
const usage = { prompt_tokens: 210, completion_tokens: 21, total_tokens: 231 }
const session = {
  session_id: "s1",
  started_at: "2026-12-01T07:00:00Z",
  model: "lotus-2",
  total_rounds: 1,
  status: "completed",
  total_token_usage: usage,
  tool_call_count: 1,
  message_count: 2,
  duration_ms: 153,
}
const mocks: Mock = {
  [metric + "v2/summary" + range]: {
    body: {
      chat: {
        total_tokens: usage,
        total_sessions: 7,
        active_sessions: 4,
        completed_sessions: 3,
        total_tool_calls: 2,
        total_tokens_saved: 201,
        sync_mismatch_breakdown: { message_count_mismatch: 2 },
      },
      forward: { total_requests: 3, failed_requests: 1 },
      memory: { total_memories: 14, stale_candidate_count: 4 },
      combined: { total_requests: 10, total_tokens: 442, total_errors: 1, success_rate: 83.75 },
    },
  },
  [metric + "v2/timeline" + daily]: {
    body: [
      { date: first, chat_tokens: 210, forward_tokens: 111, chat_sessions: 4, forward_requests: 2 },
      { date: today, chat_tokens: 21, forward_tokens: 100, chat_sessions: 3, forward_requests: 1 },
    ],
  },
  [metric + "by-model" + range]: {
    body: [{ model: "lotus-2", tokens: usage, sessions: 7, rounds: 11, tool_calls: 2 }],
  },
  [metric + "memory/timeline" + daily]: {
    body: [{ label: today, total_memories: 14, created_memories: 1, updated_memories: 2 }],
  },
  [metric + "usage-breakdown" + range]: {
    body: { core_tool_calls: 2, skill_load_calls: 1, mcp_calls: 0, top_skills: [{ skill_id: "checklists", count: 1 }] },
  },
  [metric + "forward/by-endpoint" + range]: {
    body: [{ endpoint: "/v1/chat?token=never-render", requests: 3, failed: 1, tokens: usage }],
  },
  [metric + "forward/requests" + range + "&limit=50"]: { body: [] },
  [metric + "sessions" + range + "&limit=100"]: { body: [session] },
  [metric + "sessions/s1"]: {
    body: {
      session,
      rounds: [
        {
          round_id: "r",
          session_id: "s1",
          model: "lotus-2",
          status: "success",
          token_usage: usage,
          started_at: session.started_at,
          tool_calls: [{ tool_name: "Read", duration_ms: 32, success: true, error: "never-render" }],
        },
      ],
    },
  },
  [sweep]: {
    body: {
      range: { startDate: first, endDate: today },
      scannedAt: session.started_at,
      assumptions: { cacheReadMultiplier: 0.2, cacheWriteMultiplier: 1, outputMultiplier: 3 },
      excluded: {},
      groups: [
        {
          provider: "dev",
          model: "lotus-2",
          windowTokens: 12000,
          rounds: 15,
          epochs: 3,
          currentTriggerRatio: 0.7,
          candidates: [{ triggerRatio: 0.8, triggerTokens: 9600, expectedCompactions: 3, deltaVsCurrentPercent: -8 }],
          recommendation: {
            kind: "band",
            bestRatio: 0.8,
            band: { fromRatio: 0.75, toRatio: 0.8 },
            savingVsCurrentPercent: 8,
          },
        },
      ],
    },
  },
}
async function start(overrides: Mock = {}, width = 1024) {
  const app = await open("./RuntimeFixture.tsx", {
    platform: "macos",
    width,
    height: 915,
    network: { ...mocks, ...overrides },
  })
  await app.press("id:metrics")
  expect(app.requests().length).toBe(0)
  await app.press("id:owner")
  await app.waitFor("id:metric-dashboard")
  return app
}
test("native metrics plot and data table keep the Host success percentage and individual series", async () => {
  const app = await start()
  await app.waitFor("id:token-plot")
  expect(app.count("text:83.8%")).toBe(1)
  expect(app.count("id:memory-plot")).toBe(1)
  expect(app.texts().join(" ").includes("never-render")).toBe(false)
  await app.press("id:token-table")
  await app.waitFor("id:token-rows")
  expect(app.texts().some((t) => t.includes("210") && t.includes("111") && t.includes("4"))).toBe(true)
  await app.press("id:token-chart")
  await app.waitFor("id:token-plot")
  await app.waitUntil(() => app.texts().some((t) => t.includes("预计最多节省 8.0%")))
  expect(app.requests().every((r) => r.method === "GET")).toBe(true)
})
test("metric session details bind the ID, report tool timing and suppress error bodies", async () => {
  const app = await start()
  await app.press("id:metric-session-0")
  await app.waitFor("text:Read · 成功 · 32 ms")
  expect(app.texts().join("").includes("never-render")).toBe(false)
  await app.press("id:confirm")
  await app.press("id:owner")
  expect(app.count("id:metric-dashboard")).toBe(0)
})
test("other session detail never replaces the selected session", async () => {
  const app = await start({
    [metric + "sessions/s1"]: {
      body: { session: { ...session, session_id: "other", model: "wrong-model" }, rounds: [] },
    },
  })
  await app.press("id:metric-session-0")
  await app.waitFor("text:数据暂不可用")
  expect(app.texts().join("").includes("wrong-model")).toBe(false)
})
test("an invalid calendar date does not request data and a valid custom range scopes both timelines and sweep", async () => {
  const app = await start({ [metric + "by-model?start_date=2024-02-27&end_date=2024-02-29"]: { body: [] } }, 550)
  await app.clear("id:metric-start")
  await app.type("id:metric-start", "2024-02-27")
  await app.clear("id:metric-end")
  await app.type("id:metric-end", "2024-02-31")
  expect(app.enabled("id:metric-apply")).toBe(false)
  await app.clear("id:metric-end")
  await app.type("id:metric-end", "2024-02-29")
  await app.press("id:metric-apply")
  await app.waitFor("text:此范围内暂无模型用量")
  expect(app.requests().filter((r) => r.url.endsWith("timeline?days=3&end_date=2024-02-29")).length).toBe(2)
  expect(app.requests().some((r) => r.url.endsWith("sweep?startDate=2024-02-27&endDate=2024-02-29"))).toBe(true)
  expect(app.count("text:83.8%")).toBe(0)
})
test("empty series differ from unavailable APIs and missing numbers are not reported as zero", async () => {
  const app = await start({
    [metric + "memory/timeline" + daily]: { body: [] },
    [metric + "v2/timeline" + daily]: { status: 503 },
    [metric + "sessions" + range + "&limit=100"]: { body: [] },
    [metric + "by-model" + range]: { body: [{ model: "partial", sessions: 1 }] },
  })
  await app.waitFor("text:暂无记忆趋势数据")
  expect(app.count("text:暂无会话记录")).toBe(1)
  expect(app.count("id:token-plot")).toBe(0)
  expect(app.count("text:数据暂不可用")).toBe(1)
  expect(app.count("text:—") > 0).toBe(true)
})
test("the ranked distribution preserves long-tail model counts and the text search reaches individual model details", async () => {
  const models = Array.from({ length: 10 }, (_, i) => ({
    model: "model-" + i,
    tokens: { total_tokens: i + 1 },
    sessions: i + 2,
    rounds: 3,
    tool_calls: 4,
  }))
  const app = await start({ [metric + "by-model" + range]: { body: models } })
  await app.waitFor("text:其他 (2)")
  expect(app.count("text:model-0")).toBe(0)
  await app.press("id:metrics-expand-models")
  await app.waitFor("text:model-0")
  await app.type("id:runtime-query", "model-3")
  expect(app.count("id:metric-dashboard")).toBe(0)
  expect(app.texts().some((t) => t.includes("4 tokens") && t.includes("3 轮"))).toBe(true)
  await app.clear("id:runtime-query")
  await app.waitFor("id:metric-dashboard")
})
test("a stale compression report from a different date range is not used", async () => {
  const app = await start({
    [sweep]: {
      body: { range: { startDate: "2000-01-01", endDate: "2000-01-02" }, groups: [], assumptions: {}, excluded: {} },
    },
  })
  await app.waitFor("text:数据源未就绪，请检查连接及后端支持。")
  expect(app.count("id:metric-sweep")).toBe(0)
})

test("metrics categories stay bound to the session row when translated", async () => {
  const app = await start()
  await app.press("id:english")
  await app.waitFor("id:metric-session-0")
  await app.press("id:runtime-filter")
  await app.press("text:Session")
  await app.waitFor("id:session-detail-s:s1")
  expect(app.shows("id:metric-dashboard")).toBe(false)
  await app.press("id:session-detail-s:s1")
  await app.waitUntil(() => app.requests().some((r) => r.url === metric + "sessions/s1"))
  expect(app.requests().every((r) => r.method === "GET")).toBe(true)
})
