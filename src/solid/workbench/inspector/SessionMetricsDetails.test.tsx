import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { expect, it, vi } from "vitest"
import { metricsService, type SessionDetail } from "@services/metrics"
import { createInspectorMetrics, runtimeRecords } from "./inspectorMetrics"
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

function Usage(props: { running: boolean }) {
  const metrics = createInspectorMetrics(() => sessionId, () => props.running ? "running" : "idle")
  return <SessionMetricsDetails metrics={metrics} />
}

it("shares the inspector read with usage and refreshes on run transitions", async () => {
  const request = vi.spyOn(metricsService, "getSessionDetail")
    .mockResolvedValueOnce(metrics(700, 200))
    .mockResolvedValueOnce(metrics(700, 200))
    .mockResolvedValueOnce({
      ...metrics(1000, 250, 0),
      command_poll_usage: { polls: 3, empty_running_polls: 0, empty_poll_ratio: 0 },
    })
  const [running, setRunning] = createSignal(false)
  const host = document.createElement("div")
  document.body.append(host)
  const dispose = render(() => <Usage running={running()} />, host)
  try {
    flush()
    const details = host.querySelector("details")!
    expect(request).toHaveBeenCalledOnce()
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
    expect(request).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain("900")

    setRunning(false)
    flush()
    await vi.waitFor(() => {
      flush()
      expect(host.textContent).toContain("1,250")
    })
    expect(host.textContent).toContain("累计前缀缓存命中率0%")
    expect(host.textContent).toContain("命令空轮询占比0% (0 / 3)")
    expect(request.mock.calls.map(([id]) => id)).toEqual([sessionId, sessionId, sessionId])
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
  const dispose = render(() => <Usage running={false} />, host)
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
  const dispose = render(() => <Usage running={false} />, host)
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

const epoch = Date.parse("2026-11-01T00:00:00Z")
const stamp = (second: number) => new Date(epoch + second * 1000).toISOString()
function runtimeFixture() {
  const detail = metrics(100, 25)
  detail.session.status = "running"
  detail.rounds = [[20, 30], [0, 10], [24, 26], [28, null]].map(([from, to], i) => ({
    session_id: sessionId, round_id: String(i), started_at: stamp(from!), completed_at: to === null ? null : stamp(to),
    status: to === null ? "running" : "success", tool_calls: [], token_usage: detail.session.total_token_usage, model: "test",
  }))
  return detail
}

it("separates wall time from overlapping recorded rounds and excludes idle gaps", () => {
  const detail = runtimeFixture()
  const running = runtimeRecords(detail, "running")
  expect(running.elapsedAt(epoch + 45_000)).toBe(45_000)
  expect(running.activeAt(epoch + 45_000)).toBe(35_000)

  detail.session.completed_at = stamp(30)
  detail.session.status = "awaiting_response"
  const waiting = runtimeRecords(detail, "waiting")
  expect(waiting.elapsedAt(epoch + 62_000)).toBe(62_000)
  expect(waiting.activeAt(epoch + 62_000)).toBe(20_000)

  detail.session.status = "completed"
  const idle = runtimeRecords(detail, "idle")
  expect(idle.elapsedAt(epoch + 80_000)).toBe(30_000)
  expect(idle.activeAt(epoch + 80_000)).toBe(20_000)
})

it("does not infer elapsed or active time from invalid or incomplete historical timestamps", () => {
  const detail = runtimeFixture()
  detail.rounds = [detail.rounds[3], { ...detail.rounds[0], completed_at: stamp(18) }]
  detail.session.started_at = "unknown"
  const idle = runtimeRecords(detail, "idle")
  expect(idle.elapsedAt(epoch)).toBeUndefined()
  expect(idle.activeAt(epoch)).toBeUndefined()
})

it("cancels obsolete reads when switching sessions and ignores late metrics", async () => {
  let resolve!: (data: SessionDetail) => void
  const late = new Promise<SessionDetail>(done => { resolve = done })
  const request = vi.spyOn(metricsService, "getSessionDetail").mockReturnValueOnce(late).mockResolvedValue(null)
  const [id, select] = createSignal(sessionId)
  const host = document.createElement("div")
  const dispose = render(() => {
    const resource = createInspectorMetrics(id, () => "idle")
    return <span>{resource.detail()?.session.session_id ?? (resource.detail() === null ? "empty" : "loading")}</span>
  }, host)
  try {
    flush()
    select("other")
    flush()
    expect(request.mock.calls[0][1]?.aborted).toBe(true)
    resolve(runtimeFixture())
    await vi.waitFor(() => {
      flush()
      expect(host.textContent).toBe("empty")
    })
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    dispose()
    request.mockRestore()
  }
})

it("ticks locally, polls only during execution and releases timers when hidden", async () => {
  vi.useFakeTimers()
  vi.setSystemTime(epoch + 40_000)
  const request = vi.spyOn(metricsService, "getSessionDetail").mockResolvedValue(runtimeFixture())
  const [phase, setPhase] = createSignal<"running" | "waiting">("running")
  const host = document.createElement("div")
  const dispose = render(() => {
    const resource = createInspectorMetrics(() => sessionId, phase)
    return <span>{resource.elapsed()} / {resource.active()}</span>
  }, host)
  try {
    const advance = async (ms: number) => {
      flush()
      await vi.advanceTimersByTimeAsync(ms)
      flush()
    }
    await advance(0)
    await advance(3000)
    expect(host.textContent).toBe("43000 / 33000")
    expect(request).toHaveBeenCalledOnce()
    await advance(12_000)
    expect(request).toHaveBeenCalledTimes(2)
    setPhase("waiting")
    await advance(0)
    await advance(20_000)
    expect(host.textContent).toBe("75000 / 20000")
    expect(request).toHaveBeenCalledTimes(3)
  } finally {
    dispose()
    flush()
    request.mockRestore()
    vi.useRealTimers()
  }
})
