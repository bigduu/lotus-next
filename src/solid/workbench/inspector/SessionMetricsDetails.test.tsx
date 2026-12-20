import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { expect, it, vi } from "vitest"
import { metricsService, type SessionDetail } from "@services/metrics"
import { SessionMetricsDetails } from "./SessionMetricsDetails"

const sessionId = "session-with-usage"
function metrics(input: number, output: number, cacheRead?: number): SessionDetail {
  return {
    session: {
      session_id: sessionId, model: "model", started_at: "2026-11-01T00:00:00Z", status: "completed",
      total_rounds: 2, total_token_usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output },
      tool_call_count: 1, tool_breakdown: { Read: 1 }, message_count: 4,
    },
    rounds: [],
    prefix_cache_usage: cacheRead === undefined ? undefined : {
      input_tokens: input, cache_read_input_tokens: cacheRead, measured_calls: 2,
    },
  }
}

it("refreshes an open usage disclosure when the run finishes", async () => {
  const request = vi.spyOn(metricsService, "getSessionDetail")
    .mockResolvedValueOnce(metrics(700, 200))
    .mockResolvedValueOnce({
      ...metrics(1000, 250, 0),
      command_poll_usage: { polls: 3, empty_running_polls: 0, empty_poll_ratio: 0 },
    })
  const [running, setRunning] = createSignal(false)
  const host = document.createElement("div")
  document.body.append(host)
  const dispose = render(() => <SessionMetricsDetails sessionId={sessionId} running={running()} />, host)
  try {
    flush()
    const details = host.querySelector("details")!
    expect(request).not.toHaveBeenCalled()
    details.open = true
    details.dispatchEvent(new Event("toggle"))
    flush()
    await vi.waitFor(() => {
      flush()
      expect(host.textContent).toContain("900")
    })
    expect(request).toHaveBeenCalledOnce()
    expect(host.textContent).toContain("累计前缀缓存命中率暂无数据")

    expect(host.textContent).not.toContain("命令空轮询占比")
    setRunning(true)
    flush()
    expect(request).toHaveBeenCalledOnce()
    expect(host.textContent).toContain("900")

    setRunning(false)
    flush()
    await vi.waitFor(() => {
      flush()
      expect(host.textContent).toContain("1,250")
    })
    expect(host.textContent).toContain("累计前缀缓存命中率0%")
    expect(host.textContent).toContain("命令空轮询占比0% (0 / 3)")
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls.map(([id]) => id)).toEqual([sessionId, sessionId])
  } finally {
    dispose()
    host.remove()
    request.mockRestore()
  }
})

it.each([
  [6, 5, 5 / 6, "83.3% (5 / 6)"],
  [2, 2, 1, "100% (2 / 2)"],
  [0, 0, 0, null],
  [2, 3, 1, null],
  [3, 1, 0, null],
  [3, 1, NaN, null],
  [4, 1.5, 0.375, null],
] as const)("renders only consistent empty poll counts (total %s, empty %s, ratio %s)", async (polls, empty, ratio, expected) => {
  const request = vi.spyOn(metricsService, "getSessionDetail").mockResolvedValue({
    ...metrics(700, 200),
    command_poll_usage: { polls, empty_running_polls: empty, empty_poll_ratio: ratio },
  })
  const host = document.createElement("div")
  const dispose = render(() => <SessionMetricsDetails sessionId={sessionId} running={false} />, host)
  try {
    flush()
    const details = host.querySelector("details")!
    details.open = true
    details.dispatchEvent(new Event("toggle"))
    await vi.waitFor(() => {
      flush()
      expect(host.querySelector(".usage-summary")?.textContent).toContain("900")
    })
    const usage = host.querySelector(".usage-exact")?.textContent
    if (expected) expect(usage).toContain(`命令空轮询占比${expected}`)
    else expect(usage).not.toContain("命令空轮询占比")
    expect(usage?.includes("只读轮询")).toBe(expected !== null)
  } finally {
    dispose()
    request.mockRestore()
  }
})

it.each([true, false])("keeps exact usage and draws a split only when totals agree (%s)", async (consistent) => {
  const result = metrics(120_000, 30_000)
  if (!consistent) result.session.total_token_usage!.total_tokens = 151_000
  const request = vi.spyOn(metricsService, "getSessionDetail").mockResolvedValue(result)
  const host = document.createElement("div")
  const dispose = render(() => <SessionMetricsDetails sessionId={sessionId} running={false} />, host)
  try {
    flush()
    const details = host.querySelector("details")!
    details.open = true
    details.dispatchEvent(new Event("toggle"))
    await vi.waitFor(() => {
      flush()
      expect(host.querySelector(".usage-summary")?.textContent).toContain(consistent ? "15万" : "15.1万")
    })
    expect(host.querySelector(".usage-exact")?.textContent).toContain(consistent ? "150,000" : "151,000")
    expect(host.querySelector<HTMLElement>(".usage-split span")?.style.getPropertyValue("--usage-fill")).toBe(consistent ? "0.8" : undefined)
  } finally {
    dispose()
    request.mockRestore()
  }
})
