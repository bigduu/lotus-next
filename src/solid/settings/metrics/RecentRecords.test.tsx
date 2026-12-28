import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, beforeEach, expect, it } from "vitest"
import type { ForwardRequestMetrics, SessionMetrics, SessionStatus } from "@services/metrics"
import i18n, { changeLocale } from "@shared/i18n/runtime"
import { uiText } from "@shared/i18n/text"
import type { MetricsSectionStatus } from "./createMetricsDashboard"
import { RecentRecords } from "./RecentRecords"

const start = "2026-12-20T03:45:00Z"
const states: SessionStatus[] = ["running", "awaiting_response", "completed", "cancelled", "completed", "error"]
const sessions = states.map((status, index): SessionMetrics => ({
  session_id: `session-${index}`, started_at: start, status, model: `model-${index}`, message_count: 11,
  duration_ms: 61000, total_rounds: 6, tool_call_count: 3, tool_breakdown: { Read: 2, Bash: 1 },
  total_token_usage: { prompt_tokens: 1250, completion_tokens: 525, total_tokens: 1775 },
}))
const request = {
  forward_id: "fwd-1", started_at: start, model: "test-forward", endpoint: "/v1/messages",
  is_stream: true, status_code: 429, error: "Too many requests", duration_ms: 125,
} satisfies ForwardRequestMetrics

const host = document.createElement("div")
let dispose: () => void
const initial = i18n.resolvedLanguage === "en-US" ? "en-US" : "zh-CN"
beforeEach(async () => {
  await changeLocale("en-US", { persist: false })
  document.body.appendChild(host)
})
afterEach(async () => {
  dispose()
  host.remove()
  await changeLocale(initial, { persist: false })
})

function show(forwardOnly = false) {
  const [kind, setKind] = createSignal<"sessions" | "forward">("sessions")
  const [day, setDay] = createSignal<string | null>("2026-12-20")
  const [status, setStatus] = createSignal<MetricsSectionStatus>("available")
  const [records, setRecords] = createSignal(sessions)
  dispose = render(() => (
    <RecentRecords sessions={records()} requests={[request, {
      ...request, forward_id: "fwd-2", status: "pending", error: null, status_code: null,
    }]} day={day()} model={null} clearDay={() => setDay(null)} clearModel={() => {}}
      resetKey={`${day()}-${kind()}`} kind={kind()} onKind={setKind} status={status()} forwardOnly={forwardOnly} />
  ), host)
  flush()
  return { setStatus, setRecords }
}

function click(name: string) {
  const button = [...host.querySelectorAll("button")].find((item) => (item.ariaLabel ?? item.textContent) === name)
  expect(button, name).toBeDefined()
  button!.click()
  flush()
}

function openFirst() {
  host.querySelector<HTMLButtonElement>("tbody button")!.click()
  flush()
  return document.querySelector<HTMLElement>('[role="dialog"]')!
}

it("keeps five rows per page, resets on filter changes and excludes active work from issues", () => {
  const { setRecords } = show()
  expect(host.querySelectorAll("tbody tr")).toHaveLength(5)
  expect(host.textContent).toContain("Awaiting response")
  click(uiText("metrics_next"))
  expect(host.querySelectorAll("tbody tr")).toHaveLength(1)
  expect(host.textContent).toContain("model-5")
  setRecords([...sessions])
  flush()
  expect(host.textContent).not.toContain("model-0")
  click(uiText("metrics_clear_day"))
  expect(host.textContent).toContain("model-0")
  click(uiText("metrics_next"))
  click(uiText("metrics_issues_only"))
  expect(host.querySelectorAll("tbody tr")).toHaveLength(2)
  expect(host.textContent).toContain("model-3")
  expect(host.textContent).toContain("model-5")
  click(uiText("metrics_issues_only"))
  expect(host.textContent).toContain("model-0")
  click(uiText("metrics_forward"))
  expect(host.textContent).toContain("Pending")
  click(uiText("metrics_issues_only"))
  expect(host.querySelectorAll("tbody tr")).toHaveLength(1)
  expect(host.textContent).toContain("429")
  click(uiText("metrics_sessions"))
  expect(host.querySelectorAll("tbody tr")).toHaveLength(5)
  expect(host.textContent).toContain("model-0")
})

it("keeps session usage and tool names accessible in the dialog through a refresh", () => {
  const { setRecords } = show()
  const dialog = openFirst()
  for (const value of ["session-0", "Active", "1,775", "1,250", "525", "Read", "Bash"]) {
    expect(dialog.textContent).toContain(value)
  }
  setRecords([{ ...sessions[0], status: "completed" }])
  flush()
  expect(dialog.textContent).toContain("Completed")
  dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  flush()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it("shows forward errors without a reported status, without treating pending requests as failures", () => {
  show(true)
  expect(host.querySelector("section")?.ariaLabel).toContain("50")
  expect(host.textContent).toContain("Pending")
  const dialog = openFirst()
  for (const value of ["fwd-1", "429", "Too many requests", "Stream", "/v1/messages", "125 ms"]) {
    expect(dialog.textContent).toContain(value)
  }
})

it("distinguishes unavailable data from stale rows and empty issue results", () => {
  const { setStatus, setRecords } = show()
  setStatus("stale")
  flush()
  expect(host.textContent).toContain("Showing previously loaded data")
  expect(host.textContent).toContain("model-0")
  setStatus("unavailable")
  flush()
  expect(host.textContent).toContain("Data unavailable")
  expect(host.querySelector("table")).toBeNull()
  setStatus("available")
  setRecords(sessions.slice(0, 3))
  flush()
  click(uiText("metrics_issues_only"))
  expect(host.textContent).toContain(uiText("metrics_no_issues"))
})
