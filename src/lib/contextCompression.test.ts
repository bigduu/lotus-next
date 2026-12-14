import { describe, expect, it } from "vitest"
import {
  compressionBudgetReceived, compressionFeedbackFromStatus, compressionRunEnded,
  summaryFeedback, type ContextCompressionFeedback,
} from "./contextCompression"

describe("safe context compression feedback", () => {
  it.each([
    ["failed_candidate_plan:/private/token=secret", { status: "failed", reason: "candidate_plan" }],
    ["failed_empty_summary", { status: "failed", reason: "empty_summary" }],
    ["failed_empty_summary:private diagnostic", { status: "failed", reason: "other" }],
    ["failed_postcondition:raw summary", { status: "failed", reason: "postcondition" }],
    ["failed:provider message", { status: "failed", reason: "other" }],
    ["failed_future_status:sensitive", { status: "failed", reason: "other" }],
    ["deferred_tool_protocol:tool result", { status: "deferred", reason: "tool_protocol" }],
    ["deferred_future_status:sensitive", { status: "deferred", reason: "other" }],
    ["skipped_no_background_model", { status: "skipped", reason: "no_model" }],
    ["skipped_future_status:sensitive", { status: "skipped", reason: "other" }],
    ["cancelled:private reason", { status: "cancelled" }],
    ["canceled", { status: "cancelled" }],
  ])("projects %s without backend diagnostics", (status, feedback) => {
    expect(compressionFeedbackFromStatus(null, status as string)).toEqual(feedback)
  })

  it("only an observed start begins the summary animation", () => {
    for (const progress of ["chunk:1/3", "future_status:secret", "started:unrecognized"]) {
      expect(compressionFeedbackFromStatus(null, progress)).toBeNull()
    }
    const running = compressionFeedbackFromStatus(null, "started")!
    expect(running).toEqual({ status: "running" })
    expect(compressionFeedbackFromStatus(running, "chunk:1/3")).toBe(running)
    for (const malformed of [null, undefined, {}, 0]) {
      expect(compressionFeedbackFromStatus(running, malformed as unknown as string)).toBe(running)
    }
  })

  it("requires an observed attempt to report completion and waits for an actual budget", () => {
    expect(summaryFeedback(null)).toEqual({ status: "unconfirmed" })
    expect(compressionFeedbackFromStatus(null, "completed")).toEqual({ status: "unconfirmed" })
    const completed = summaryFeedback({ status: "running" })
    expect(completed).toEqual({ status: "completed", awaitingUsage: true })
    const refreshed = compressionBudgetReceived(completed)
    expect(refreshed).toEqual({ status: "completed", awaitingUsage: false })
    expect(summaryFeedback(refreshed)).toBe(refreshed)
    expect(compressionFeedbackFromStatus(refreshed, "completed")).toBe(refreshed)
  })

  it.each<ContextCompressionFeedback>([
    { status: "failed", reason: "candidate_plan" },
    { status: "deferred", reason: "tool_protocol" },
    { status: "skipped", reason: "no_model" },
    { status: "cancelled" },
    { status: "unconfirmed" },
  ])("late receipts and usage do not turn $status into success", (outcome) => {
    expect(summaryFeedback(outcome)).toBe(outcome)
    expect(compressionBudgetReceived(outcome)).toBe(outcome)
    expect(compressionFeedbackFromStatus(outcome, "unknown:private detail")).toBe(outcome)
    expect(compressionRunEnded(outcome)).toBe(outcome)
  })

  it("distinguishes a cancelled summary from an unconfirmed run ending", () => {
    expect(compressionRunEnded({ status: "running" }, true)).toEqual({ status: "cancelled" })
    expect(compressionRunEnded({ status: "running" })).toEqual({ status: "unconfirmed" })
    const completed: ContextCompressionFeedback = { status: "completed", awaitingUsage: true }
    expect(compressionRunEnded(completed, true)).toBe(completed)
    expect(compressionRunEnded(null)).toBeNull()
  })
})

it("projects bounded stage counters only after an observed start", () => {
  const started = compressionFeedbackFromStatus(null, "started")
  expect(compressionFeedbackFromStatus(started, "map:3/4 private")).toEqual({
    status: "running", progress: { phase: "summarizing", part: 3, total: 4 },
  })
  expect(compressionFeedbackFromStatus(started, "multipart_final_reduce:1/3")).toEqual({
    status: "running", progress: { phase: "merging", part: 1, total: 3 },
  })
  for (const status of ["map:0/1", "map:4/2", "map:9/9000000", "map:2/3-suffix"]) {
    expect(compressionFeedbackFromStatus(started, status)).toBe(started)
  }
  expect(compressionFeedbackFromStatus(null, "map:2/3")).toBeNull()
  expect(compressionFeedbackFromStatus(started, "failed_summary_reasoning")).toEqual({ status: "failed", reason: "reasoning" })
  const failed = compressionFeedbackFromStatus(started, "failed_summary_deadline")
  expect(compressionFeedbackFromStatus(failed, "map:2/3")).toBe(failed)
})

it("does not report a background result as saved before adoption", () => {
  const background = compressionFeedbackFromStatus(null, "background_started")
  expect(compressionFeedbackFromStatus(background, "background_ready")).toBeNull()
  expect(compressionFeedbackFromStatus(background, "failed_background")).toEqual({status:"failed", reason:"background"})
})
