import { beforeEach, expect, it, vi } from "vitest"
const mock = vi.hoisted(() => ({ postOnce: vi.fn(), getOnce: vi.fn() }))
vi.mock("@services/api", () => ({ apiClient: mock }))
import { agentClient } from "./AgentService"

const sessionId = "fixture/session"
const unchanged = { session_id: sessionId, status: "unchanged" }
const compacted = {
  ...unchanged,
  status: "compacted",
  usage_before_percent: 71.2,
  usage_after_percent: 24,
  token_usage: {
    total_tokens: 24000, system_tokens: 1000, summary_tokens: 2000, window_tokens: 21000,
    budget_limit: 96000, max_context_tokens: 100000, truncation_occurred: false, segments_removed: 0,
  },
}
beforeEach(() => {
  mock.postOnce.mockReset()
  mock.getOnce.mockReset()
})

it.each([unchanged, compacted])("posts once to the encoded maintenance endpoint", async (receipt) => {
  mock.postOnce.mockResolvedValue(receipt)
  await expect(agentClient.compactSessionContext(sessionId)).resolves.toBe(receipt)
  expect(mock.postOnce).toHaveBeenCalledExactlyOnceWith(
    "sessions/fixture%2Fsession/compact", undefined, { logicalTimeoutMs: 310_000 },
  )
})

it.each([
  undefined, {}, { ...unchanged, session_id: "other" }, { ...unchanged, status: "started" },
  { ...compacted, usage_after_percent: undefined }, { ...compacted, token_usage: null },
  { ...compacted, token_usage: { ...compacted.token_usage, total_tokens: -1 } },
])("rejects malformed compaction acknowledgement %#", async (receipt) => {
  mock.postOnce.mockResolvedValue(receipt)
  await expect(agentClient.compactSessionContext(sessionId)).rejects.toThrow("Invalid context compaction receipt")
  expect(mock.postOnce).toHaveBeenCalledOnce()
})

const observation = {
  session_id: sessionId,
  configured_strategy: "message_summary",
  active: { id: "attempt", strategy: "message_summary", phase: "summarizing", part: 2, total: 4, elapsed_ms: 38000 },
  applied: { id: "previous", strategy: "summary" },
}

it("reads live progress and the distinct durable result without retry or cache", async () => {
  const { signal } = new AbortController()
  mock.getOnce.mockResolvedValue(observation)
  await expect(agentClient.getSessionCompactionStatus(sessionId, signal)).resolves.toBe(observation)
  expect(mock.getOnce).toHaveBeenCalledExactlyOnceWith(
    "sessions/fixture%2Fsession/compact", { cache: "no-store", signal },
  )
})

it.each([
  { ...observation, session_id: "other" },
  { ...observation, active: { ...observation.active, part: 5 } },
  { ...observation, active: { ...observation.active, background: "false" } },
  { ...observation, active: { ...observation.active, cancellable: 1 } },
  { ...observation, active: { ...observation.active, phase: "provider detail" } },
  { ...observation, applied: { ...observation.applied, strategy: "unconfirmed" } },
])("rejects malformed compaction observations %#", async (status) => {
  mock.getOnce.mockResolvedValue(status)
  await expect(agentClient.getSessionCompactionStatus(sessionId)).rejects.toThrow(/compaction/)
})

it("encodes the exact attempt when cancelling and never retries the POST", async () => {
  mock.postOnce.mockResolvedValue({ status: "cancelling" })
  await agentClient.cancelSessionCompaction(sessionId, "attempt/old")
  expect(mock.postOnce).toHaveBeenCalledOnce()
  expect(mock.postOnce.mock.calls[0][0]).toBe("sessions/fixture%2Fsession/compact/attempt%2Fold/cancel")
})

it("discards unknown diagnostics while preserving valid progress", async () => {
  mock.getOnce.mockResolvedValue({ ...observation, last_attempt: { id: "unknown", outcome: "backend detail" } })
  await expect(agentClient.getSessionCompactionStatus(sessionId)).resolves.toEqual(observation)
})

it.each([-1, 1.5, "2", null, Number.MAX_SAFE_INTEGER + 1])("ignores invalid reuse counters %# without dropping progress", async (reused_parts) => {
  mock.getOnce.mockResolvedValue({ ...observation, active: { ...observation.active, reused_parts } })
  await expect(agentClient.getSessionCompactionStatus(sessionId)).resolves.toEqual(observation)
})

it("reads scoped history without caching and rejects wrong-session or malformed capabilities", async () => {
  const signal = new AbortController().signal
  const history = { session_id: sessionId, revision: "v1", current: null, events: [], versions: [], sources: [], capabilities: { edit: false } }
  mock.getOnce.mockResolvedValueOnce(history).mockResolvedValueOnce({ ...history, session_id: "another" })
    .mockResolvedValueOnce({ ...history, capabilities: { edit: "true" } })
  await expect(agentClient.getCompactionHistory(sessionId, signal)).resolves.toEqual(history)
  expect(mock.getOnce).toHaveBeenCalledWith("sessions/fixture%2Fsession/compact/history?limit=5", { signal, cache: "no-store" })
  await expect(agentClient.getCompactionHistory(sessionId, signal)).rejects.toThrow(/history/)
  await expect(agentClient.getCompactionHistory(sessionId, signal)).rejects.toThrow(/history/)
})

it("does not replay stale recovery operations or accept a mismatched response", async () => {
  mock.postOnce.mockResolvedValue({ session_id: "other", status: "updated" })
  const action = { action: "restore", version: 1 } as const
  await expect(agentClient.changeCompactionHistory(sessionId, "v1", action)).rejects.toThrow(/receipt/)
  expect(mock.postOnce).toHaveBeenCalledOnce()
  expect(mock.postOnce.mock.calls[0].slice(0, 2)).toEqual(["sessions/fixture%2Fsession/compact/history", { ...action, revision: "v1" }])
})

it("rejects invalid version metadata, negative projections and impossible quality counters", async () => {
  const at = "2026-10-12T12:03:00Z"
  const current = { content: "edited", tokens: 2, updated_at: at, info: { number: 2, origin: "edited" } }
  const event = { id: "pass", strategy: "summary", messages: 2, first: null, last: null, created_at: at,
    source_tokens: 22, summary_tokens: 4, latency_ms: 99, parts: [], projection: { before: 500, after: 400 },
    quality: { retained: 1, recovered: 0, missing: 0, sources: 1, notes: 0, ambiguous: 0, redirected: 0, generated_tokens: 4,
      examples: [{ source: "1", code: "KEEP-5", outcome: "retained" }] } }
  const record = { session_id: sessionId, revision: "v2", current, events: [event], versions: [], sources: [], capabilities: {} }
  const signal = new AbortController().signal
  mock.getOnce.mockResolvedValueOnce(record)
  await expect(agentClient.getCompactionHistory(sessionId, signal)).resolves.toEqual(record)
  for (const change of [
    { current: { ...current, info: { number: 2, origin: "restored", restored_from: 3 } } },
    { events: [{ ...event, projection: { before: -5, after: 42 } }] },
    { events: [{ ...event, quality: { ...event.quality, retained: 9 } }] },
    { events: [{ ...event, quality: { ...event.quality, examples: [{}] } }] },
  ]) {
    mock.getOnce.mockResolvedValueOnce({ ...record, ...change })
    await expect(agentClient.getCompactionHistory(sessionId, signal)).rejects.toThrow(/history/)
  }
})

it("validates the review against its exact summary and distinguishes task IDs from message IDs", async () => {
  const signal = new AbortController().signal
  const finding = { kind: "constraint_conflict", line: 1, source: "msg", reference: "Do not publish" }
  const review = { goals: 0, constraints: 1, tasks: 0, withdrawn: 0, partial: false, total: 1, findings: [finding] }
  const current = { content: "Publish now", tokens: 2, updated_at: "2026-10-12T12:03:00Z" }
  const record = { session_id: sessionId, revision: "v1", current, review, events: [], versions: [], sources: [], capabilities: {} }
  mock.getOnce.mockResolvedValueOnce(record)
  await expect(agentClient.getCompactionHistory(sessionId, signal)).resolves.toEqual(record)
  for (const change of [
    { current: null }, { review: { ...review, total: 2 } }, { review: { ...review, tasks: -1 } },
    ...[{ line: 2 }, { line: 0 }, { source: null }, { kind: "unknown" }, { kind: "task_conflict" }].map(patch =>
      ({ review: { ...review, findings: [{ ...finding, ...patch }] } })),
  ]) {
    mock.getOnce.mockResolvedValueOnce({ ...record, ...change })
    await expect(agentClient.getCompactionHistory(sessionId, signal)).rejects.toThrow(/history/)
  }
})

it("binds model requests and cancellation to the displayed route, revision and attempt", async () => {
  const review = { provider: "demo", model: "m", ticket: "t", sources: 1, partial: false, status: "failed" as const, attempt: "old" }
  const signal = new AbortController().signal
  const receipt = { session_id: sessionId, revision: "v2", attempt: "job/2" }
  mock.postOnce.mockResolvedValueOnce(receipt).mockResolvedValueOnce({ ...receipt, status: "cancelled" })
    .mockResolvedValueOnce({ ...receipt, revision: "old" })
  mock.getOnce.mockResolvedValueOnce({ ...receipt, running: false }).mockResolvedValueOnce({ ...receipt, running: true, attempt: "other" })
  await agentClient.startSummaryReview(sessionId, "v2", review)
  expect(mock.postOnce).toHaveBeenCalledExactlyOnceWith("sessions/fixture%2Fsession/compact/review", {
    revision: "v2", ticket: "t", previous: "old",
  })
  await expect(agentClient.summaryReviewRunning(sessionId, receipt.attempt, signal)).resolves.toBe(false)
  expect(mock.getOnce).toHaveBeenCalledExactlyOnceWith("sessions/fixture%2Fsession/compact/review/job%2F2", { signal, cache: "no-store" })
  await expect(agentClient.summaryReviewRunning(sessionId, receipt.attempt, signal)).rejects.toThrow(/status/)
  await agentClient.cancelSummaryReview(sessionId, receipt.attempt)
  expect(mock.postOnce).toHaveBeenLastCalledWith("sessions/fixture%2Fsession/compact/review/job%2F2/cancel", undefined)
  await expect(agentClient.startSummaryReview(sessionId, "v2", review)).rejects.toThrow(/receipt/)
  expect(mock.postOnce).toHaveBeenCalledTimes(3)
})

it("omits only the optional review on a bad quote, impossible scope or malformed status", async () => {
  const signal = new AbortController().signal
  const finding = { kind: "meaning_changed", source: "msg", original: "wait", summary: "ship" }
  const review = { provider: "demo", model: "m", ticket: "t", sources: 1, partial: false, status: "complete", attempt: "a", findings: [finding] }
  const current = { content: "ship now", tokens: 2, updated_at: "2026-10-12T12:03:00Z" }
  const history = { session_id: sessionId, revision: "r", current, events: [], versions: [], sources: [], capabilities: {} }
  mock.getOnce.mockResolvedValueOnce({ ...history, model_review: review })
  expect((await agentClient.getCompactionHistory(sessionId, signal)).model_review).toEqual(review)
  for (const patch of [{ sources: 33 }, { status: "running" }, { attempt: null }, { status: "unknown" },
    { findings: [{ ...finding, summary: null }] }, { findings: [{ ...finding, summary: "invented" }] }]) {
    mock.getOnce.mockResolvedValueOnce({ ...history, model_review: { ...review, ...patch } })
    await expect(agentClient.getCompactionHistory(sessionId, signal)).resolves.toEqual({ ...history, model_review: null })
  }
})

const offer = {
  strategy: "message_summary", phase: "pre-turn", reason: "above_target", dispatch: "awaiting_choice",
  estimated_input_tokens: 98000, verified_input_tokens: 85000, trigger_tokens: 80000,
  input_limit: 96000, target_tokens: 25000, projected_tokens: 45000,
  deferred: false, can_continue: true, can_compress_less: true,
}
const live = { ...observation.active, phase: "validating", background: false, cancellable: false }

it.each([
  { reason: "deadline" }, { deferred: true }, { phase: "background" }, { projected_tokens: 102000 },
  { verified_input_tokens: null }, { verified_input_tokens: 35000 }, { projected_tokens: 78000 },
  { trigger_tokens: 45000 }, { can_continue: "yes" }, { input_limit: 60000 }, { dispatch: "continuing" }, { strategy: "summary" },
])("ignores an unsafe or unknown turn choice %#", async (changes) => {
  mock.getOnce.mockResolvedValue({ ...observation, active: { ...live, recovery: { ...offer, ...changes } } })
  expect((await agentClient.getSessionCompactionStatus(sessionId)).active).toEqual(live)
})

it("never promotes a stale decision and posts to the exact active attempt once", async () => {
  mock.getOnce.mockResolvedValue({
    ...observation, active: { ...live, recovery: offer },
    last_attempt: { id: "earlier", outcome: "failed", recovery: offer },
  })
  const status = await agentClient.getSessionCompactionStatus(sessionId)
  expect(status.active?.recovery).toEqual(offer)
  expect(status.last_attempt?.recovery).toBeUndefined()
  mock.postOnce.mockResolvedValue({ status: "accepted", scope: "this_turn" })
  await agentClient.respondToCompaction(sessionId, "the/turn", "compress_less")
  expect(mock.postOnce).toHaveBeenCalledExactlyOnceWith(
    "sessions/fixture%2Fsession/compact/the%2Fturn/recovery", { action: "compress_less" },
  )
})

it("binds history continuations to the session, revision, cursor and excerpt owner", async () => {
  const signal = new AbortController().signal
  const base = { session_id: sessionId, revision: "r1", next_cursor: null }
  const event = { id: "e/1", strategy: "summary", created_at: "2026-10-12T12:03:00Z", first: "m", last: "m",
    messages: 1, source_tokens: 80, summary_tokens: 30, latency_ms: 100, parts: [] }
  const events = { ...base, events: [event] }
  const source = { id: "m", role: "user", preview: "example", pinned: false, can_pin: true, truncated: false, event: event.id }
  const sources = { ...base, event: event.id, sources: [source] }
  const read = () => agentClient.getCompactionEvents(sessionId, "r1", "c+1", signal)
  const excerpts = () => agentClient.getCompactionSources(sessionId, "r1", event.id, signal)
  mock.getOnce.mockResolvedValueOnce(events).mockResolvedValueOnce(sources)
  await expect(read()).resolves.toEqual({ rows: [event], next: null })
  await expect(excerpts()).resolves.toEqual({ rows: [source], next: null })
  expect(mock.getOnce).toHaveBeenCalledWith("sessions/fixture%2Fsession/compact/history?limit=5&revision=r1&cursor=c%2B1", { signal, cache: "no-store" })
  expect(mock.getOnce).toHaveBeenCalledWith("sessions/fixture%2Fsession/compact/history?limit=10&revision=r1&event=e%2F1", { signal, cache: "no-store" })
  for (const patch of [{ revision: "r2" }, { session_id: "other" }, { next_cursor: "c+1" }, { next_cursor: undefined },
    { events: [event, event] }, { events: [{ ...event, parts: null }] }]) {
    mock.getOnce.mockResolvedValueOnce({ ...events, ...patch })
    await expect(read()).rejects.toThrow(/event page/)
  }
  for (const patch of [{ event: "other" }, { revision: "r2" }, { sources: [{ ...source, event: "other" }] },
    { sources: [], next_cursor: "more" }, { sources: [{ ...source, preview: null }] }]) {
    mock.getOnce.mockResolvedValueOnce({ ...sources, ...patch })
    await expect(excerpts()).rejects.toThrow(/source page/)
  }
})
