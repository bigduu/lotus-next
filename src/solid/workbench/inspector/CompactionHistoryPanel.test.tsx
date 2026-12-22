import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { agentClient, type CompactionHistory } from "@services/chat/AgentService"
import { resetBackendFeatures, setBackendFeatures } from "@/lib/backendFeatures"
import { appStore } from "@shared/store/appStore/state"
import { CompactionHistoryPanel } from "./CompactionHistoryPanel"

const history = (id: string): CompactionHistory => ({
  session_id: id, revision: "rev-" + id, sources: [], versions: [], events: [],
  current: { content: "summary-" + id, updated_at: "2026-10-12T12:03:00Z", tokens: 40 },
  capabilities: { edit: true, reopen: true },
})
const initial = appStore.getState()
const host = document.createElement("div")
let dispose: () => void
afterEach(() => {
  dispose?.()
  appStore.setState(initial, true)
  host.remove()
  resetBackendFeatures()
  vi.restoreAllMocks()
})

function mount(reveal?: (id: string, message: string) => void, running = () => false) {
  const [id, select] = createSignal("a")
  document.body.append(host)
  dispose = render(() => <CompactionHistoryPanel sessionId={id()} running={running()} onRevealSource={reveal} />, host)
  flush()
  return select
}

function open() {
  const details = host.querySelector("details")!
  details.open = true
  details.dispatchEvent(new Event("toggle"))
  flush()
}
async function visible(text: string) {
  await vi.waitFor(() => { flush(); expect(host.textContent).toContain(text) })
}

it("does not probe old servers or display a previous visit after navigation", async () => {
  let finish!: (value: CompactionHistory) => void
  const read = vi.spyOn(agentClient, "getCompactionHistory")
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ ...history("b"), capabilities: {} })
  const select = mount()
  expect(host.querySelector("details")).toBeNull()
  setBackendFeatures(["session_compaction_history"])
  flush()
  expect(read).not.toHaveBeenCalled()
  open()
  select("b")
  flush()
  await visible("summary-b")
  expect(read.mock.calls[0][1].aborted).toBe(true)
  finish(history("a"))
  await Promise.resolve()
  flush()
  expect(host.textContent).not.toContain("summary-a")
  expect(host.textContent).not.toContain("修正摘要")
})

it("keeps a failed edit visible and fences writes until reloading", async () => {
  setBackendFeatures(["session_compaction_history"])
  vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValue(history("a"))
  const write = vi.spyOn(agentClient, "changeCompactionHistory").mockRejectedValue(new Error("stale"))
  mount()
  open()
  await visible("summary-a")
  const button = (name: string) => Array.from(host.querySelectorAll("button")).find(node => node.textContent === name)!
  button("修正摘要").click()
  flush()
  const input = host.querySelector("textarea")!
  input.value = "correction"
  input.dispatchEvent(new Event("input", { bubbles: true }))
  flush()
  button("保存").click()
  await visible("无法确认最新状态")
  expect(input.value).toBe("correction")
  expect(button("保存").disabled).toBe(true)
  expect(write).toHaveBeenCalledWith("a", "rev-a", { action: "edit", content: "correction" })
  vi.mocked(agentClient.getCompactionHistory).mockResolvedValueOnce({ ...history("a"), revision: "rev-new" })
  button("刷新").click()
  await visible("上次修订尚未确认")
  await vi.waitFor(() => { flush(); expect(button("修正摘要").disabled).toBe(false) })
  button("修正摘要").click()
  flush()
  expect(host.querySelector("textarea")!.value).toBe("correction")
  button("保存").click()
  await visible("无法确认最新状态")
  expect(write).toHaveBeenLastCalledWith("a", "rev-new", { action: "edit", content: "correction" })
})

it("previews a version before restoring by its fenced slot and keeps generation metrics separate", async () => {
  setBackendFeatures(["session_compaction_history"])
  const record = history("a")
  const at = record.current!.updated_at
  record.current!.info = { number: 9, origin: "restored", restored_from: 6 }
  record.versions.push({ version: 0, updated_at: at, tokens: 52, info: { number: 8, origin: "edited" }, content: "<b>old</b>" })
  record.capabilities.restore = true
  record.events.push({ id: "pass", created_at: at, strategy: "summary", messages: 3, first: "1", last: "3",
    source_tokens: 800, summary_tokens: 30, latency_ms: 200, parts: [], projection: { before: 460, after: 500 },
    quality: { sources: 2, retained: 0, recovered: 0, missing: 0, redirected: 1, ambiguous: 2, notes: 0, generated_tokens: 28, examples: [] } })
  vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValue(record)
  const write = vi.spyOn(agentClient, "changeCompactionHistory").mockRejectedValue(new Error("stale"))
  mount()
  open()
  await visible("v9 · 恢复自 v6")
  expect(host.textContent).toContain("预计请求增加 40 tokens")
  expect(host.textContent).toContain("未发现可核对的编号")
  expect(host.textContent).toContain("引用修正 1 · 待核实 2")
  expect(host.textContent).not.toContain("恢复此版本")
  const button = (name: string) => Array.from(host.querySelectorAll("button")).find(node => node.textContent === name)!
  button("与当前版对比").click()
  await visible("-12 tokens")
  expect(host.querySelector("[data-change=removed]")?.textContent).toContain("<b>old</b>")
  expect(host.querySelector("[data-summary-diff] b")).toBeNull()
  expect(write).not.toHaveBeenCalled()
  button("恢复此版本").click()
  await visible("无法确认最新状态")
  expect(write).toHaveBeenCalledWith("a", "rev-a", { action: "restore", version: 0 })
  expect(button("恢复此版本").disabled).toBe(true)
})

it("never infers request savings or quality from an old summary size", async () => {
  setBackendFeatures(["session_compaction_history"])
  const record = history("a")
  record.events.push({ id: "pass", created_at: record.current!.updated_at, strategy: "summary", messages: 3,
    first: null, last: null, source_tokens: 800, summary_tokens: 30, latency_ms: 200, parts: [] })
  vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValue(record)
  mount()
  open()
  await visible("没有生成时的校验记录")
  expect(host.textContent).toContain("未记录压缩前后的请求用量")
  expect(host.textContent).not.toContain("770")
})

it("links source findings to the scoped message and never renders untrusted HTML", async () => {
  setBackendFeatures(["session_compaction_history"])
  const record = history("a")
  record.current!.content = "Saved text\n<img src=bad>Deploy now"
  record.review = { goals: 1, constraints: 1, tasks: 1, withdrawn: 1, total: 4, partial: true, findings: [
    { kind: "withdrawn_active", source: "undo", reference: "Withdraw[ship]", line: 2 },
    { kind: "goal_missing", source: "goal", reference: "Export PDF", line: null },
    { kind: "constraint_missing", source: "limits", reference: "<b>Offline</b>", line: null },
    { kind: "completion_unverified", source: null, reference: "QA-7", line: 1 },
  ] }
  vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValue(record)
  const reveal = vi.fn()
  mount(reveal)
  open()
  await visible("已撤销的约束可能再次生效")
  const panel = host.querySelector<HTMLDetailsElement>("[data-semantic-review]")!
  expect(panel.open).toBe(true)
  expect(panel.textContent).toContain("只核对了部分内容")
  expect(panel.textContent).toContain("<img src=bad>Deploy now")
  expect(panel.querySelector("b,img")).toBeNull()
  expect(panel.querySelectorAll("button")).toHaveLength(3)
  panel.querySelector("button")!.click()
  expect(reveal).toHaveBeenCalledWith("a", "undo")
  expect(panel.querySelector("[data-semantic-kind=completion_unverified] button")).toBeNull()
})

it("distinguishes no eligible evidence from a clean review and hides stale results on failure", async () => {
  setBackendFeatures(["session_compaction_history"])
  const record = history("a")
  record.review = { goals: 0, constraints: 0, withdrawn: 0, tasks: 0, total: 0, partial: false, findings: [] }
  vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValueOnce(record).mockRejectedValueOnce(new Error("offline"))
  mount()
  open()
  await visible("没有识别到可核对")
  expect(host.textContent).not.toContain("未发现明显冲突")
  Array.from(host.querySelectorAll("button")).find(node => node.textContent === "刷新")!.click()
  await visible("无法确认最新状态")
  expect(host.querySelector("[data-semantic-review]")).toBeNull()
})

it("never starts a review on read or retries an uncertain request on refresh", async () => {
  setBackendFeatures(["session_compaction_history"])
  const model = { provider: "demo", model: "m", ticket: "t", sources: 1, partial: true, attempt: null, status: "idle" as const }
  const read = vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValue({ ...history("a"), model_review: model })
  const start = vi.spyOn(agentClient, "startSummaryReview").mockRejectedValue(new Error("uncertain"))
  mount()
  open()
  await visible("用模型复核")
  expect(start).not.toHaveBeenCalled()
  const button = () => host.querySelector<HTMLButtonElement>("[data-model-review] button")!
  button().click()
  await visible("无法确认复核状态")
  expect(start).toHaveBeenCalledWith("a", "rev-a", model)
  read.mockResolvedValueOnce({ ...history("a"), model_review: { ...model, status: "failed", reason: "invalid", attempt: "j" } })
  button().click()
  await visible("无法核实模型")
  expect(start).toHaveBeenCalledOnce()
})

it("follows an accepted start receipt even when chat starts before the response", async () => {
  setBackendFeatures(["session_compaction_history"])
  const [running, setRunning] = createSignal(false)
  const model = { provider: "demo", model: "m", ticket: "t", sources: 1, partial: false }
  vi.spyOn(agentClient, "getCompactionHistory")
    .mockResolvedValueOnce({ ...history("a"), model_review: { ...model, status: "idle", attempt: null } })
    .mockResolvedValue({ ...history("a"), model_review: { ...model, status: "running", attempt: "accepted" } })
  let accept!: () => void
  const start = vi.spyOn(agentClient, "startSummaryReview").mockImplementation(() => new Promise(done => { accept = done }))
  mount(undefined, running)
  open()
  await visible("用模型复核")
  host.querySelector<HTMLButtonElement>("[data-model-review] button")!.click()
  setRunning(true)
  flush()
  expect(host.textContent).not.toContain("用模型复核")
  accept()
  await visible("取消复核")
  expect(start).toHaveBeenCalledOnce()
})

it("keeps the accepted attempt and its poll when chat starts, then cancels only once", async () => {
  setBackendFeatures(["session_compaction_history"])
  const [running, setRunning] = createSignal(false)
  const model = { provider: "demo", model: "m", ticket: "t", sources: 1, partial: false, status: "running" as const, attempt: "job" }
  const read = vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValueOnce({ ...history("a"), model_review: model })
    .mockResolvedValue({ ...history("a"), model_review: { ...model, status: "cancelled" } })
  const poll = vi.spyOn(agentClient, "summaryReviewRunning").mockImplementation(() => new Promise(() => {}))
  const start = vi.spyOn(agentClient, "startSummaryReview")
  const cancel = vi.spyOn(agentClient, "cancelSummaryReview").mockResolvedValue()
  mount(undefined, running)
  open()
  await visible("正在后台复核")
  await vi.waitFor(() => expect(poll).toHaveBeenCalledOnce(), { timeout: 3000 })
  setRunning(true)
  flush()
  expect(poll.mock.calls[0][2].aborted).toBe(false)
  const button = host.querySelector<HTMLButtonElement>("[data-model-review] button")!
  expect(button.textContent).toBe("取消复核")
  button.click()
  button.click()
  await visible("已取消本次复核")
  expect(read).toHaveBeenCalledTimes(2)
  expect(cancel).toHaveBeenCalledExactlyOnceWith("a", "job")
  expect(start).not.toHaveBeenCalled()
  expect(host.textContent).not.toContain("重新复核")
})

it.each(["chat ends", "history reopens"])("waits for a pending cancellation before reading again when %s", async scenario => {
  setBackendFeatures(["session_compaction_history"])
  const [running, setRunning] = createSignal(true)
  let finish!: () => void
  let cancelled = false
  const cancel = vi.spyOn(agentClient, "cancelSummaryReview").mockImplementation(() => new Promise<void>(resolve => {
    finish = () => { cancelled = true; resolve() }
  }))
  const read = vi.spyOn(agentClient, "getCompactionHistory").mockImplementation(async () => ({
    ...history("a"), model_review: { provider: "demo", model: "m", ticket: "t", sources: 1, partial: false,
      status: cancelled ? "cancelled" : "running", attempt: "job" },
  }))
  mount(undefined, running)
  open()
  await visible("取消复核")
  const button = () => host.querySelector<HTMLButtonElement>("[data-model-review] button")
  button()!.click()
  flush()
  const refresh = Array.from(host.querySelectorAll("button")).find(node => node.textContent === "刷新")!
  expect(refresh.disabled).toBe(true)
  refresh.click()
  if (scenario === "chat ends") {
    setRunning(false)
    flush()
  } else {
    const details = host.querySelector("details")!
    details.open = false
    details.dispatchEvent(new Event("toggle"))
    flush()
    open()
  }
  await Promise.resolve()
  flush()
  expect(read).toHaveBeenCalledOnce()
  button()?.click()
  expect(cancel).toHaveBeenCalledExactlyOnceWith("a", "job")
  finish()
  await visible("已取消本次复核")
  expect(read).toHaveBeenCalledTimes(2)
})

it("hides idle actions and old model findings during chat until history is refreshed", async () => {
  setBackendFeatures(["session_compaction_history"])
  const [running, setRunning] = createSignal(false)
  const model = { provider: "demo", model: "m", ticket: "t", sources: 1, partial: false }
  vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValueOnce({ ...history("a"), model_review: {
    ...model, status: "complete", attempt: "old", findings: [{ kind: "goal_missing", original: "Old quote", source: "s", summary: null }],
  } }).mockResolvedValue({ ...history("a"), model_review: { ...model, status: "idle", attempt: null } })
  mount(undefined, running)
  open()
  await visible("Old quote")
  setRunning(true)
  flush()
  expect(host.querySelector("[data-model-review]")).toBeNull()
  setRunning(false)
  await visible("用模型复核")
  expect(host.textContent).not.toContain("Old quote")
  setRunning(true)
  flush()
  expect(host.querySelector("[data-model-review]")).toBeNull()
})

it("stops polling a model review when navigating and discards late receipt state", async () => {
  setBackendFeatures(["session_compaction_history"])
  const model = { provider: "demo", model: "m", ticket: "t", sources: 1, partial: false, status: "running" as const, attempt: "job" }
  const read = vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValueOnce({ ...history("a"), model_review: model })
    .mockResolvedValue(history("b"))
  let resolve!: (active: boolean) => void
  const poll = vi.spyOn(agentClient, "summaryReviewRunning").mockImplementation(() => new Promise(done => { resolve = done }))
  const select = mount()
  open()
  await visible("正在后台复核")
  await vi.waitFor(() => expect(poll).toHaveBeenCalledOnce(), { timeout: 3000 })
  select("b")
  await visible("summary-b")
  expect(poll.mock.calls[0][2].aborted).toBe(true)
  resolve(false)
  await Promise.resolve()
  flush()
  expect(read).toHaveBeenCalledTimes(2)
  expect(host.querySelector("[data-model-review]")).toBeNull()
})

it("renders only the checked passages, opens the correct source and hides results during edits", async () => {
  setBackendFeatures(["session_compaction_history"])
  const reveal = vi.fn()
  vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValue({ ...history("a"), model_review: {
    provider: "demo", model: "m", ticket: "t", sources: 2, partial: false, status: "complete", attempt: "job",
    findings: [{ kind: "condition_lost", source: "source-id", original: "Keep a copy.", summary: null }],
  } })
  mount(reveal)
  open()
  await visible("Keep a copy.")
  expect(host.textContent).toContain("未找到对应表述")
  const button = (name: string) => Array.from(host.querySelectorAll("button")).find(node => node.textContent === name)!
  button("查看原消息").click()
  expect(reveal).toHaveBeenCalledWith("a", "source-id")
  button("修正摘要").click()
  flush()
  expect(host.querySelector("[data-model-review]")).toBeNull()
})

it.each(["none", "usage", "truncation"])("invalidates history usage snapshots while preserving newer %s events", async newer => {
  setBackendFeatures(["session_compaction_history"])
  const old = { totalTokens: 15, systemTokens: 5, summaryTokens: 4, windowTokens: 6, budgetLimit: 30 }
  const fresh = { ...old, totalTokens: 22, windowTokens: 13 }
  appStore.setState({
    chats: ["a", "b"].map(id => ({
      id, kind: "root" as const, rootSessionId: id, parentSessionId: null, title: id, createdAt: 1, messageCount: 0, messages: [],
      config: { systemPromptId: "", baseSystemPrompt: "", lastUsedEnhancedPrompt: null, projectId: null,
        tokenUsage: old, truncationOccurred: true, segmentsRemoved: 4 },
    })),
    tokenUsages: { a: old }, truncationOccurred: { a: true }, segmentsRemoved: { a: 4 },
  })
  vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValue(history("a"))
  vi.spyOn(agentClient, "changeCompactionHistory").mockImplementation(async () => {
    if (newer === "usage") appStore.getState().updateTokenUsage("a", fresh)
    if (newer === "truncation") appStore.getState().setTruncationInfo("a", true, 8)
  })
  mount()
  open()
  await visible("summary-a")
  const button = (name: string) => Array.from(host.querySelectorAll("button")).find(node => node.textContent === name)!
  button("修正摘要").click()
  flush()
  const input = host.querySelector("textarea")!
  input.value = "revised"
  input.dispatchEvent(new Event("input", { bubbles: true }))
  flush()
  button("保存").click()
  await visible("摘要已更新")
  const state = appStore.getState()
  const config = state.chats[0].config
  expect(state.tokenUsages.a?.totalTokens).toBe(newer === "usage" ? 22 : undefined)
  expect(config.tokenUsage).toEqual(state.tokenUsages.a)
  expect(config.truncationOccurred).toBe(newer === "truncation" ? true : undefined)
  expect(config.segmentsRemoved).toBe(newer === "truncation" ? 8 : undefined)
  expect(state.chats[1].config.tokenUsage).toEqual(old)
})

function records(count: number): CompactionHistory {
  const data = history("a")
  data.events = Array.from({ length: count }, (_, i) => ({
    id: "e" + i, created_at: data.current!.updated_at, strategy: "summary", messages: 1, first: "first-" + i, last: "last-" + i,
    source_tokens: 60, summary_tokens: 12, latency_ms: 50, parts: [],
  }))
  return data
}
const excerpt = (i: number) => ({
  id: "m" + i, event: "e0", role: "user", pinned: false, can_pin: true, truncated: false, preview: "excerpt-" + i,
})
const moreButton = (name: string) => Array.from(host.querySelectorAll("button")).find(node => node.textContent === name)
const countEvents = () => host.querySelectorAll("[data-compaction-event]").length
function openExcerpts() {
  const el = host.querySelector<HTMLDetailsElement>("[data-compaction-event] details:last-child")!
  el.open = true
  el.dispatchEvent(new Event("toggle"))
  flush()
}

it("reveals older server windows gradually without probing for more data", async () => {
  setBackendFeatures(["session_compaction_history"])
  const data = records(12)
  data.sources = Array.from({ length: 13 }, (_, i) => excerpt(i))
  vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValue(data)
  const pages = vi.spyOn(agentClient, "getCompactionEvents")
  const sources = vi.spyOn(agentClient, "getCompactionSources")
  mount()
  open()
  await visible("加载更早的记录")
  expect(countEvents()).toBe(5)
  expect(host.textContent).not.toContain("first-1")
  expect(host.textContent).not.toContain("excerpt-0")
  openExcerpts()
  await visible("excerpt-9")
  expect(host.textContent).not.toContain("excerpt-10")
  moreButton("加载更多摘录")!.click()
  await visible("excerpt-12")
  moreButton("加载更早的记录")!.click()
  flush()
  expect(countEvents()).toBe(10)
  moreButton("加载更早的记录")!.click()
  flush()
  expect(countEvents()).toBe(12)
  expect(moreButton("加载更早的记录")).toBeUndefined()
  expect(pages).not.toHaveBeenCalled()
  expect(sources).not.toHaveBeenCalled()
})

it("retries without losing the first page, fetches excerpts only on demand and cancels on navigation", async () => {
  setBackendFeatures(["session_compaction_history"])
  const data = { ...records(5), next_cursor: "next" }
  vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValueOnce(data).mockResolvedValueOnce(history("b"))
  const pages = vi.spyOn(agentClient, "getCompactionEvents").mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ rows: records(6).events.slice(5), next: null })
  const sources = vi.spyOn(agentClient, "getCompactionSources")
    .mockResolvedValueOnce({ rows: [excerpt(0)], next: "more" })
    .mockImplementationOnce(() => new Promise(() => {}))
  const select = mount()
  open()
  await visible("加载更早的记录")
  moreButton("加载更早的记录")!.click()
  await visible("加载失败")
  expect(countEvents()).toBe(5)
  moreButton("加载更早的记录")!.click()
  await vi.waitFor(() => { flush(); expect(countEvents()).toBe(6) })
  expect(moreButton("加载更早的记录")).toBeUndefined()
  expect(pages).toHaveBeenCalledWith("a", "rev-a", "next", expect.anything())
  expect(sources).not.toHaveBeenCalled()
  openExcerpts()
  await visible("excerpt-0")
  moreButton("加载更多摘录")!.click()
  moreButton("加载更多摘录")!.click()
  expect(sources).toHaveBeenCalledTimes(2)
  expect(sources).toHaveBeenLastCalledWith("a", "rev-a", "e0", expect.anything(), "more")
  select("b")
  await visible("summary-b")
  expect(sources.mock.calls[1][3].aborted).toBe(true)
  expect(host.textContent).not.toContain("excerpt-0")
})
