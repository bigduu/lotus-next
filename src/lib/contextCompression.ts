/** Safe UI projection; backend status suffixes and summary text never enter it. */
export type ContextCompressionFeedback =
  | { status: "running"; progress?: { phase: "summarizing" | "merging"; part: number; total: number } }
  | { status: "background" }
  | { status: "completed"; awaitingUsage: boolean }
  | { status: "failed"; reason: "candidate_plan" | "empty_summary" | "postcondition" | "background" | "deadline" | "reasoning" | "other" }
  | { status: "deferred"; reason: "tool_protocol" | "other" }
  | { status: "skipped"; reason: "no_model" | "other" }
  | { status: "cancelled" }
  | { status: "unconfirmed" }

const tagged = (value: string, tag: string) => value === tag || value.startsWith(`${tag}:`)

export function summaryFeedback(previous: ContextCompressionFeedback | null): ContextCompressionFeedback {
  if (previous?.status === "running") return { status: "completed", awaitingUsage: true }
  // A duplicate receipt must not put an already-refreshed meter back into waiting.
  // An unpaired receipt cannot turn a failed/cancelled attempt into success.
  return previous ?? { status: "unconfirmed" }
}

export function compressionFeedbackFromStatus(
  previous: ContextCompressionFeedback | null,
  status: string,
): ContextCompressionFeedback | null {
  if (typeof status !== "string") return previous
  if (status === "started") return { status: "running" }
  if (status === "background_started") return { status: "background" }
  if (status === "background_ready") return previous?.status === "background" ? null : previous
  if (status === "failed_background") return { status: "failed", reason: "background" }
  if (status === "failed_summary_reasoning") return { status: "failed", reason: "reasoning" }
  if (status === "failed_summary_deadline") return { status: "failed", reason: "deadline" }
  if (previous?.status === "running") {
    // Discard all diagnostics after the two bounded counters.
    const match = /^(map|reduce|intermediate_reduce|final_reduce|multipart_final_reduce):(\d{1,6})\/(\d{1,6})(?: |$)/.exec(status)
    if (match) {
      const phase = match[1] === "map" ? "summarizing" : "merging"
      const part = Number(match[2])
      const total = Number(match[3])
      if (part > 0 && part <= total) return { status: "running", progress: { phase, part, total } }
    }
  }
  if (status === "completed") return summaryFeedback(previous)
  if (tagged(status, "cancelled") || tagged(status, "canceled")) return { status: "cancelled" }
  if (tagged(status, "failed_candidate_plan")) return { status: "failed", reason: "candidate_plan" }
  if (status === "failed_empty_summary") return { status: "failed", reason: "empty_summary" }
  if (tagged(status, "failed_postcondition")) return { status: "failed", reason: "postcondition" }
  if (tagged(status, "failed") || status.startsWith("failed_")) return { status: "failed", reason: "other" }
  if (tagged(status, "deferred_tool_protocol")) return { status: "deferred", reason: "tool_protocol" }
  if (tagged(status, "deferred") || status.startsWith("deferred_")) return { status: "deferred", reason: "other" }
  if (tagged(status, "skipped_no_background_model")) return { status: "skipped", reason: "no_model" }
  if (tagged(status, "skipped") || status.startsWith("skipped_")) return { status: "skipped", reason: "other" }
  // Progress/unknown strings can retain a confirmed started state, but cannot
  // start an animation, erase a useful outcome or be rendered as raw diagnostics.
  return previous
}

export function compressionBudgetReceived(previous: ContextCompressionFeedback | null): ContextCompressionFeedback | null {
  return previous?.status === "completed" && previous.awaitingUsage
    ? { status: "completed", awaitingUsage: false }
    : previous
}

export function compressionRunEnded(previous: ContextCompressionFeedback | null, cancelled = false): ContextCompressionFeedback | null {
  if (previous?.status === "background") return null
  return previous?.status === "running"
    ? { status: cancelled ? "cancelled" : "unconfirmed" }
    : previous
}
