import { createSignal } from "solid-js"
import { render as mount, type ComponentProps, type JSX } from "@solidjs/web"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { changeLocale } from "@shared/i18n/runtime"
import { uiText } from "@shared/i18n/text"
import type { ContextCompressionFeedback } from "@/lib/contextCompression"
import { resetBackendFeatures, setBackendFeatures } from "@/lib/backendFeatures"
import { agentClient, type SessionCompactionStatus } from "@services/chat/AgentService"
import { settleChat } from "../chatInteractionTestHarness"
import { ContextCompressionNotice } from "./ContextCompressionNotice"

// Vitest only transforms the application's Solid JSX. Preserve the icon's
// observable SVG attributes without loading Lucide's uncompiled JSX entry.
vi.mock("@lucide/solid", () => ({
  LoaderCircle: (props: Pick<JSX.IntrinsicElements["svg"], "aria-hidden" | "class">) =>
    <svg aria-hidden={props["aria-hidden"]} class={props.class} />,
  X: (props: Pick<JSX.IntrinsicElements["svg"], "aria-hidden">) => <svg aria-hidden={props["aria-hidden"]} />,
}))

type Props = ComponentProps<typeof ContextCompressionNotice>
let dispose: (() => void) | undefined
let setProps: (value: Props) => void
let host: HTMLDivElement

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"))
  const [props, set] = createSignal<Props>({})
  setProps = set
  dispose = mount(() => <ContextCompressionNotice feedback={props().feedback} sessionId={props().sessionId}
    runActive={props().runActive} manualPending={props().manualPending} onActivity={props().onActivity} />, host)
})

afterEach(() => {
  dispose?.()
  host.remove()
  resetBackendFeatures()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const render = (feedback?: ContextCompressionFeedback | null, sessionId?: string) =>
  settleChat(() => setProps({ feedback, sessionId }))

const cases: { feedback: ContextCompressionFeedback; key: Parameters<typeof uiText>[0] }[] = [
  { feedback: { status: "running" }, key: "context_compression_notice_running" },
  { feedback: { status: "completed", awaitingUsage: true }, key: "context_compression_notice_completed_waiting" },
  { feedback: { status: "completed", awaitingUsage: false }, key: "context_compression_notice_completed" },
  { feedback: { status: "failed", reason: "candidate_plan" }, key: "context_compression_notice_failed_candidate" },
  { feedback: { status: "failed", reason: "empty_summary" }, key: "context_compression_notice_empty_summary" },
  { feedback: { status: "failed", reason: "postcondition" }, key: "context_compression_notice_failed_postcondition" },
  { feedback: { status: "failed", reason: "reasoning" }, key: "compact_reasoning_unsupported" },
  { feedback: { status: "failed", reason: "other" }, key: "context_compression_notice_failed" },
  { feedback: { status: "deferred", reason: "tool_protocol" }, key: "context_compression_notice_deferred_tool" },
  { feedback: { status: "deferred", reason: "other" }, key: "context_compression_notice_deferred" },
  { feedback: { status: "skipped", reason: "no_model" }, key: "context_compression_notice_skipped_no_model" },
  { feedback: { status: "skipped", reason: "other" }, key: "context_compression_notice_skipped" },
  { feedback: { status: "cancelled" }, key: "context_compression_notice_cancelled" },
  { feedback: { status: "unconfirmed" }, key: "context_compression_notice_unconfirmed" },
]

it.each(["en-US", "zh-CN"] as const)("announces distinct safe outcome messages in %s", async (locale) => {
  await changeLocale(locale)
  const messages: string[] = []
  for (const entry of cases) {
    await render(entry.feedback)
    const notice = host.querySelector('[role="status"]')!
    expect(notice.getAttribute("aria-live")).toBe("polite")
    expect(notice.getAttribute("aria-atomic")).toBe("true")
    expect(notice.textContent).toBe(uiText(entry.key))
    expect(notice.textContent).not.toBe(entry.key)
    expect(notice.textContent).not.toMatch(/40\s*%/)
    messages.push(notice.textContent!)
  }
  expect(new Set(messages).size).toBe(cases.length)
  expect(uiText("context_compression_notice_empty_summary")).toBe(locale === "zh-CN"
    ? "本次未能压缩上下文。聊天记录已保留。"
    : "Context compression could not finish. Your conversation history was preserved.")
  expect(uiText("context_compression_notice_failed_postcondition")).toContain(locale === "zh-CN" ? "未采用" : "not used")
  expect(uiText("context_compression_notice_completed_waiting")).toContain(locale === "zh-CN" ? "下一次提示词" : "next prompt")
  expect(uiText("context_compression_notice_completed")).toContain(locale === "zh-CN" ? "指令、工具和近期消息" : "instructions, tools, and recent messages")
})

const absentOrUnknown: [string, unknown][] = [
  ["absent", undefined], ["null", null], ["unknown status", { status: "unrecognized" }],
  ["raw status suffix", { status: "failed_candidate_plan:private-diagnostic" }],
  ["unknown reason", { status: "failed", reason: "private-diagnostic" }],
  ["unconfirmed completion shape", { status: "completed" }],
]
it.each(absentOrUnknown)("renders nothing for %s feedback", async (_name, feedback) => {
  await render(feedback as ContextCompressionFeedback | null | undefined)
  expect(host.childElementCount).toBe(0)
  expect(host.textContent).toBe("")
})

it("shows an aria-hidden spinner only while running, with animation limited to motion-safe preference", async () => {
  for (const entry of cases) {
    await render(entry.feedback)
    const spinner = host.querySelector('[class*="animate-spin"]')
    if (entry.feedback.status === "running") {
      expect(spinner?.getAttribute("aria-hidden")).toBe("true")
      expect(spinner?.classList.contains("motion-safe:animate-spin")).toBe(true)
      expect(spinner?.classList.contains("animate-spin")).toBe(false)
    } else {
      expect(spinner).toBeNull()
      expect(host.querySelector('[class*="animate-"]')).toBeNull()
    }
  }
})

it("retains completed feedback across immediate rerenders and shows the next outcome", async () => {
  await render({ status: "running" })
  expect(host.querySelector("svg")).not.toBeNull()
  await render({ status: "completed", awaitingUsage: true })
  expect(host.textContent).toBe(uiText("context_compression_notice_completed_waiting"))
  expect(host.querySelector('[class*="animate-spin"]')).toBeNull()
  await render({ status: "completed", awaitingUsage: true })
  expect(host.textContent).toBe(uiText("context_compression_notice_completed_waiting"))
  await render({ status: "completed", awaitingUsage: false })
  expect(host.textContent).toBe(uiText("context_compression_notice_completed"))
  await render({ status: "failed", reason: "postcondition" })
  expect(host.textContent).toBe(uiText("context_compression_notice_failed_postcondition"))
  await render(null)
  expect(host.childElementCount).toBe(0)
})

it("never includes diagnostic suffixes, summary bodies, model names or paths from extra backend fields", async () => {
  const extra = {
    backendStatus: "failed_postcondition:private-backend-diagnostic",
    summary: "Private summary text <script>must not appear</script>",
    model: "private-summary-model-id", path: "/private/mock/summary.json",
  }
  for (const entry of cases) {
    await render({ ...entry.feedback, ...extra })
    expect(host.textContent).toBe(uiText(entry.key))
    for (const value of Object.values(extra)) expect(host.textContent).not.toContain(value)
    expect(host.querySelector("script")).toBeNull()
  }
})

it("uses durable readback to clear a stale running event without promoting the configured strategy", async () => {
  await changeLocale("en-US")
  setBackendFeatures(["session_compaction_status"])
  vi.spyOn(agentClient, "getSessionCompactionStatus").mockResolvedValue({
    session_id: "chat",
    configured_strategy: "message_summary",
    active: null,
    applied: { id: "previous", strategy: "summary" },
  })
  await render({ status: "running" }, "chat")
  expect(host.querySelector('[class*="animate-spin"]')).toBeNull()
  expect(host.textContent).toContain(uiText("compact_status_applied", {
    strategy: uiText("context_full_summary_label"),
  }))
  expect(host.textContent).toContain(uiText("compact_status_pending_strategy", {
    strategy: uiText("context_message_summary_label"),
  }))
})

it("keeps one status read when an idle session settles its composer props", async () => {
  setBackendFeatures(["session_compaction_status"])
  const readback = vi.spyOn(agentClient, "getSessionCompactionStatus").mockResolvedValue({
    session_id: "chat",
    configured_strategy: "summary",
    active: null,
    applied: null,
  })

  await render(undefined, "chat")
  await settleChat(() => setProps({ sessionId: "chat", manualPending: false, runActive: false, feedback: null }))
  await settleChat(() => setProps({ sessionId: "chat", manualPending: false, runActive: true }))
  expect(readback).toHaveBeenCalledOnce()

  await settleChat(() => setProps({ sessionId: "chat", manualPending: true }))
  expect(readback).toHaveBeenCalledTimes(2)
})

it("shows a saved attempt when the stream never sends its terminal event", async () => {
  await changeLocale("en-US")
  vi.useFakeTimers()
  setBackendFeatures(["session_compaction_status"])
  let status: SessionCompactionStatus = {
    session_id: "chat",
    configured_strategy: "message_summary",
    active: null,
    applied: { id: "previous", strategy: "summary" },
  }
  vi.spyOn(agentClient, "getSessionCompactionStatus").mockImplementation(async () => status)
  const running: Props = { sessionId: "chat", runActive: true, feedback: { status: "running" } }
  const ended: Props = { sessionId: "chat", feedback: { status: "unconfirmed" } }

  await render(undefined, "chat")
  expect(host.querySelector("button")).not.toBeNull()
  await settleChat(() => setProps(running))
  expect(host.textContent).toBe("")

  status = { ...status, active: { id: "attempt", strategy: "message_summary", phase: "saving", elapsed_ms: 8_000 } }
  await settleChat(() => vi.advanceTimersByTimeAsync(2_000))
  expect(host.textContent).toContain(uiText("compact_status_saving"))

  status = { ...status, active: null, applied: { id: "attempt", strategy: "message_summary" } }
  await settleChat(() => vi.advanceTimersByTimeAsync(2_000))
  expect(host.querySelector("button")).not.toBeNull()
  expect(host.textContent).toContain(uiText("compact_status_applied", {
    strategy: uiText("context_message_summary_label"),
  }))
  await settleChat(() => setProps(ended))
  expect(host.querySelector("button")).not.toBeNull()
  expect(host.textContent).not.toContain(uiText("context_compression_notice_unconfirmed"))

  await settleChat(() => setProps(running))
  expect(host.textContent).toBe("")
  await settleChat(() => setProps(ended))
  expect(host.textContent).toBe(uiText("context_compression_notice_unconfirmed"))

  // A new receipt can arrive between polls, and the next attempt may start
  // while stream feedback still carries the same running status.
  await settleChat(() => setProps(running))
  status = { ...status, applied: { id: "later", strategy: "message_summary" } }
  await settleChat(() => vi.advanceTimersByTimeAsync(2_000))
  expect(host.querySelector("button")).not.toBeNull()
  status = { ...status, active: { id: "next", strategy: "message_summary", phase: "preparing", elapsed_ms: 2_000 } }
  await settleChat(() => vi.advanceTimersByTimeAsync(2_000))
  expect(host.textContent).toContain(uiText("compact_status_preparing"))
  expect(host.querySelector("button")).toBeNull()
})

it("rediscovers a running compaction after transient errors on reopen", async () => {
  await changeLocale("en-US")
  vi.useFakeTimers()
  setBackendFeatures(["session_compaction_status"])
  const readback = vi.spyOn(agentClient, "getSessionCompactionStatus")
    .mockRejectedValueOnce(new Error("temporary failure"))
    .mockRejectedValueOnce(new Error("temporary failure"))
    .mockResolvedValue({
      session_id: "chat",
      configured_strategy: "message_summary",
      active: { id: "attempt", strategy: "message_summary", phase: "summarizing", part: 2, total: 3, elapsed_ms: 8000, reused_parts: 1 },
      applied: { id: "previous", strategy: "message_summary" },
    })

  await render(undefined, "chat")
  expect(readback).toHaveBeenCalledTimes(1)
  expect(host.textContent).toBe("")

  await settleChat(() => vi.advanceTimersByTimeAsync(4_000))
  expect(readback).toHaveBeenCalledTimes(3)
  expect(host.textContent).toContain(uiText("compact_status_summarizing", { part: 2, total: 3 }))
  expect(host.textContent).toContain(uiText("compact_status_reused", { count: 1 }))
  expect(host.textContent).not.toContain(uiText("compact_status_applied", {
    strategy: uiText("context_message_summary_label"),
  }))
})

it("bounds background discovery retries and reads again on focus", async () => {
  vi.useFakeTimers()
  setBackendFeatures(["session_compaction_status"])
  const readback = vi.spyOn(agentClient, "getSessionCompactionStatus").mockRejectedValue(new Error("offline"))

  await render(undefined, "chat")
  await settleChat(() => vi.advanceTimersByTimeAsync(20_000))
  expect(readback).toHaveBeenCalledTimes(3)

  readback.mockResolvedValue({
    session_id: "chat",
    configured_strategy: "message_summary",
    active: null,
    applied: { id: "attempt", strategy: "message_summary" },
  })
  await settleChat(() => { window.dispatchEvent(new Event("focus")) })
  expect(host.textContent).toContain(uiText("compact_status_applied", {
    strategy: uiText("context_message_summary_label"),
  }))
})

it("dismisses a saved result across refreshes and revisits and shows the next result", async () => {
  setBackendFeatures(["session_compaction_status"])
  let appliedId = "first"
  const readback = vi.spyOn(agentClient, "getSessionCompactionStatus").mockImplementation(async (sessionId) => ({
    session_id: sessionId, configured_strategy: "message_summary", active: null,
    applied: sessionId === "chat" ? { id: appliedId, strategy: "message_summary" } : null,
  }))
  const close = () => host.querySelector<HTMLButtonElement>("button")
  await render(undefined, "chat")
  expect(close()?.getAttribute("aria-label")).toBe(uiText("context_compression_notice_dismiss"))
  await settleChat(() => close()?.click())
  expect(host.childElementCount).toBe(0)

  await render(undefined, "other")
  await render(undefined, "chat")
  expect(readback).toHaveBeenLastCalledWith("chat", expect.any(AbortSignal))
  expect(host.childElementCount).toBe(0)

  appliedId = "next"
  await settleChat(() => { window.dispatchEvent(new Event("focus")) })
  expect(close()).not.toBeNull()
})

it("automatically clears a completed notice without hiding running or failed feedback", async () => {
  vi.useFakeTimers()
  await render({ status: "completed", awaitingUsage: true }, "chat")
  await settleChat(() => vi.advanceTimersByTimeAsync(4_000))
  await render({ status: "completed", awaitingUsage: false }, "chat")
  expect(host.querySelector("button")).not.toBeNull()
  await settleChat(() => vi.advanceTimersByTimeAsync(4_001))
  expect(host.childElementCount).toBe(0)

  await render({ status: "running" }, "chat")
  await settleChat(() => vi.advanceTimersByTimeAsync(10_000))
  expect(host.textContent).toBe(uiText("context_compression_notice_running"))
  await render({ status: "failed", reason: "other" }, "chat")
  await settleChat(() => vi.advanceTimersByTimeAsync(10_000))
  expect(host.textContent).toBe(uiText("context_compression_notice_failed"))
  expect(host.querySelector("button")).toBeNull()
})

it("shows the newer failed checkpoint instead of a prior successful strategy after reload", async () => {
  setBackendFeatures(["session_compaction_status"])
  vi.spyOn(agentClient, "getSessionCompactionStatus").mockResolvedValue({
    session_id: "chat", configured_strategy: "summary", active: null,
    last_attempt: { id: "failed", outcome: "failed_checkpoint" },
    applied: { id: "previous", strategy: "summary" },
  })
  await render(undefined, "chat")
  expect(host.textContent).toBe(uiText("compact_save_failed"))
  expect(host.querySelector('[class*="animate-spin"]')).toBeNull()
})

it("releases a recovered busy state during a sustained outage and keeps checking for a receipt", async () => {
  vi.useFakeTimers()
  setBackendFeatures(["session_compaction_status"])
  const read = vi.spyOn(agentClient, "getSessionCompactionStatus").mockResolvedValue({
    session_id: "chat", configured_strategy: "summary", applied: null,
    active: { id: "active", strategy: "summary", phase: "preparing", elapsed_ms: 10 },
  })
  const onActivity = vi.fn()
  await render(undefined, "chat")
  await settleChat(() => setProps({ sessionId: "chat", onActivity }))
  read.mockRejectedValue(new Error("offline"))
  await settleChat(() => vi.advanceTimersByTimeAsync(2_000))
  expect(host.textContent).toContain(uiText("compact_status_checking"))
  await settleChat(() => vi.advanceTimersByTimeAsync(4_000))
  expect(onActivity).toHaveBeenLastCalledWith(null)
  expect(host.textContent).toBe(uiText("context_compression_notice_unconfirmed"))
  expect(host.querySelector('[class*="animate-spin"]')).toBeNull()
  read.mockResolvedValue({
    session_id: "chat", configured_strategy: "summary", active: null, applied: null,
    last_attempt: { id: "active", outcome: "timed_out" },
  })
  await settleChat(() => vi.advanceTimersByTimeAsync(10_000))
  expect(host.textContent).toBe(uiText("compact_timeout"))
})

const turnChoice = {
  strategy: "summary", phase: "pre-turn", reason: "above_target", dispatch: "awaiting_choice",
  estimated_input_tokens: 98000, verified_input_tokens: 85000, trigger_tokens: 80000,
  input_limit: 96000, target_tokens: 25000, projected_tokens: 45000,
  deferred: false, can_continue: true, can_compress_less: true,
} as const

it.each(["continue", "compress_less"] as const)("submits only one live %s decision even on a lost acknowledgement", async action => {
  await changeLocale("en-US")
  setBackendFeatures(["session_compaction_status"])
  const submit = vi.spyOn(agentClient, "respondToCompaction").mockRejectedValue(new Error("offline"))
  vi.spyOn(agentClient, "getSessionCompactionStatus").mockResolvedValue({
    session_id: "chat", configured_strategy: "summary", applied: null,
    active: { id: "decision", phase: "validating", elapsed_ms: 3_000, strategy: "summary", recovery: turnChoice },
  })
  await settleChat(() => setProps({ sessionId: "chat", runActive: true, feedback: { status: "running" } }))
  const controls = host.querySelectorAll("button")
  expect(controls.length).toBe(2)
  expect(host.textContent).toContain("45,000")
  const chosen = controls[action === "continue" ? 0 : 1]
  await settleChat(() => { chosen.click(); chosen.click() })
  expect(submit).toHaveBeenCalledExactlyOnceWith("chat", "decision", action)
  expect(host.textContent).toContain(uiText("compact_recovery_unknown"))
  expect(host.querySelector("button")).toBeNull()
})

it.each(["cannot_fit", "continuing"] as const)("shows the confirmed %s outcome without offering a duplicate action", async dispatch => {
  await changeLocale("en-US")
  setBackendFeatures(["session_compaction_status"])
  const recovery = { ...turnChoice, reason: "deadline" as const, dispatch, can_continue: false, can_compress_less: false, projected_tokens: null }
  vi.spyOn(agentClient, "getSessionCompactionStatus").mockResolvedValue({
    session_id: "chat", configured_strategy: "summary", active: null, applied: null,
    last_attempt: { id: "timeout", outcome: "timed_out", recovery },
  })
  await render({ status: "failed", reason: "deadline" }, "chat")
  expect(host.textContent).toContain(uiText("compact_recovery_timeout"))
  expect(host.textContent).toContain(uiText(dispatch === "continuing" ? "compact_recovery_continued" : "compact_recovery_cannot_fit"))
  expect(host.textContent).not.toContain(uiText("compact_recovery_continue"))
  expect(host.textContent).not.toContain("45,000")
})

it("bounds the fit check without claiming dispatch or blocking the editor", async () => {
  await changeLocale("en-US")
  vi.useFakeTimers()
  setBackendFeatures(["session_compaction_status"])
  const recovery = { ...turnChoice, dispatch: "checking" as const, can_continue: false, can_compress_less: false }
  const get = vi.spyOn(agentClient, "getSessionCompactionStatus").mockResolvedValue({
    session_id: "chat", configured_strategy: "summary", active: null, applied: null,
    last_attempt: { id: "checking", outcome: "skipped", recovery },
  })
  await render({ status: "failed", reason: "postcondition" }, "chat")
  expect(host.textContent).toContain(uiText("compact_recovery_checking"))
  await settleChat(() => vi.advanceTimersByTimeAsync(10_000))
  expect(host.textContent).toContain(uiText("compact_recovery_unconfirmed"))
  expect(host.querySelector("button")?.getAttribute("aria-label")).toBe(uiText("context_compression_notice_dismiss"))
  await settleChat(() => vi.advanceTimersByTimeAsync(8_000))
  expect(host.childElementCount).toBe(0)
  expect(get).toHaveBeenCalledTimes(5)
})

it.each(["dismiss", "expire"])("clears a confirmed one-turn exception on %s", async mode => {
  await changeLocale("en-US")
  vi.useFakeTimers()
  setBackendFeatures(["session_compaction_status"])
  const id = "exception-" + mode
  let status: SessionCompactionStatus = {
    session_id: "chat", configured_strategy: "summary", applied: null,
    active: { id, strategy: "summary", phase: "saving", elapsed_ms: 5_000 },
  }
  vi.spyOn(agentClient, "getSessionCompactionStatus").mockImplementation(async () => status)
  await settleChat(() => setProps({ sessionId: "chat", feedback: { status: "running" }, runActive: true }))
  status = { ...status, active: null, applied: { id, strategy: "summary", compressed_less: true } }
  await settleChat(() => vi.advanceTimersByTimeAsync(2_000))
  expect(host.textContent).toContain(uiText("compact_recovery_saved"))
  await render({ status: "completed", awaitingUsage: false }, "chat")
  await render(undefined, "chat")
  const close = host.querySelector("button")
  expect(close?.getAttribute("aria-label")).toBe(uiText("context_compression_notice_dismiss"))
  if (mode === "dismiss") await settleChat(() => close?.click())
  else await settleChat(() => vi.advanceTimersByTimeAsync(8_000))
  expect(host.childElementCount).toBe(0)
  await settleChat(() => { window.dispatchEvent(new Event("focus")) })
  expect(host.childElementCount).toBe(0)
})
