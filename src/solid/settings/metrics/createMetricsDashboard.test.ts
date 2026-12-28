import { createRoot, createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { createMetricsDashboard } from "./createMetricsDashboard"

const range = { startDate: "2026-12-01", endDate: "2026-12-07", days: 7 }
const day = "2026-12-03"
let dispose: () => void

afterEach(() => {
  dispose()
  vi.useRealTimers()
})

async function settle() {
  flush()
  await vi.advanceTimersByTimeAsync(0)
  flush()
}

async function mount(period = range) {
  vi.useFakeTimers()
  const sweep = vi.spyOn(apiClient, "getOnce").mockResolvedValue({})
  const read = vi.spyOn(apiClient, "get").mockImplementation(vi.fn(async (path: string) => {
    const params = new URL(path, location.origin).searchParams
    const label = params.get("start_date") === params.get("end_date") ? params.get("start_date") : "period"
    return [{ model: params.get("model") ?? label }]
  }))
  const [filters, setFilters] = createSignal(period)
  const [scope, setScope] = createSignal<{ day: string | null; model: string | null }>({ day: null, model: null })
  const dashboard = createRoot((cleanup) => {
    dispose = cleanup
    return createMetricsDashboard(filters, scope)
  })
  await settle()
  async function select(day: string | null, model: string | null = null) {
    setScope({ day, model })
    await settle()
  }
  return { dashboard, select, read, sweep, setFilters }
}

it("fetches just the drilled day, applies model only to sessions, and restores the period without reloading", async () => {
  const { dashboard, select, read, sweep } = await mount()
  expect(read).toHaveBeenCalledTimes(8)
  const updated = dashboard.lastUpdated()
  expect(updated).not.toBeNull()
  const period = dashboard.data()
  read.mockClear()
  await select(day)
  const dates = "start_date=2026-12-03&end_date=2026-12-03"
  expect(read.mock.calls.map(([url]) => url).sort()).toEqual([
    `metrics/by-model?${dates}`,
    `metrics/forward/requests?${dates}&limit=50`,
    `metrics/sessions?${dates}&limit=20`,
  ])
  expect(dashboard.scopedData().models[0].model).toBe(day)
  expect(dashboard.scopedData().sessions[0].model).toBe(day)
  expect(dashboard.scopedData().forwardRequests[0].model).toBe(day)
  read.mockClear()
  await select(day, "a/b")
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0][0]).toBe(`metrics/sessions?${dates}&model=a%2Fb&limit=20`)
  expect(dashboard.scopedData().sessions[0].model).toBe("a/b")
  expect(dashboard.scopedData().models[0].model).toBe(day)
  expect(dashboard.scopedData().forwardRequests[0].model).toBe(day)
  await select(null, "a/b")
  expect(read.mock.calls[1][0]).toBe("metrics/sessions?start_date=2026-12-01&end_date=2026-12-07&model=a%2Fb&limit=20")
  expect(dashboard.scopedData().models).toEqual(period.models)
  expect(dashboard.scopedData().forwardRequests).toEqual(period.forwardRequests)
  await select(null)
  expect(read).toHaveBeenCalledTimes(2)
  expect(sweep).toHaveBeenCalledTimes(1)
  expect(dashboard.scopedData().sessions).toEqual(period.sessions)
  expect(dashboard.data()).toEqual(period)
  expect(dashboard.lastUpdated()).toBe(updated)
})

it("isolates loading and failures by model and ignores a late response after switching", async () => {
  const { dashboard, select, read } = await mount()
  await select(null, "first")
  let complete!: (rows: unknown[]) => void
  read.mockReturnValueOnce(new Promise((resolve) => { complete = resolve }))
  await select(null, "slow")
  expect(dashboard.scopedStatus("sessions")).toBe("loading")
  expect(dashboard.scopedData().sessions).toEqual([])
  read.mockRejectedValueOnce(new Error("unavailable"))
  await select(null, "new")
  complete([{ model: "slow" }])
  await settle()
  expect(dashboard.scopedStatus("sessions")).toBe("unavailable")
  expect(dashboard.scopedData().sessions).toEqual([])
  expect(dashboard.sectionStatus("sessions")).toBe("available")
  expect(dashboard.errors()).toEqual([])
  await dashboard.refresh()
  flush()
  expect(dashboard.scopedStatus("sessions")).toBe("available")
  expect(dashboard.scopedData().sessions[0].model).toBe("new")
  expect(dashboard.data().sessions[0].model).toBe("period")
})

it("polls only visible metrics and retains stale rows only within the same drilldown", async () => {
  const { dashboard, select, read } = await mount()
  await select(day)
  read.mockClear()
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
  await vi.advanceTimersByTimeAsync(30_000)
  expect(read).not.toHaveBeenCalled()
  visibility.mockReturnValue("visible")
  read.mockRejectedValue(new Error("outage"))
  const updated = dashboard.lastUpdated()
  await vi.advanceTimersByTimeAsync(30_000)
  flush()
  expect(read).toHaveBeenCalledTimes(11)
  expect(dashboard.scopedStatus("models")).toBe("stale")
  expect(dashboard.scopedData().models[0].model).toBe(day)
  expect(dashboard.lastUpdated()).toBe(updated)
  expect(dashboard.errors()).toHaveLength(8)
  await select("2026-12-04")
  expect(dashboard.scopedStatus("models")).toBe("unavailable")
  expect(dashboard.scopedData().models).toEqual([])
  expect(dashboard.scopedData().sessions).toEqual([])
  expect(dashboard.scopedData().forwardRequests).toEqual([])
  await select(null)
  expect(dashboard.scopedStatus("models")).toBe("stale")
  expect(dashboard.scopedData().models[0].model).toBe("period")
})

it("uses the existing rows when the period already matches the drilled day", async () => {
  const { select, read } = await mount({ startDate: day, endDate: day, days: 1 })
  await select(day)
  expect(read).toHaveBeenCalledTimes(8)
  await select(day, "selected")
  expect(read).toHaveBeenCalledTimes(9)
})

it("retains the original dates of a stale summary when the date range changes", async () => {
  const { dashboard, setFilters, read } = await mount()
  const today = { startDate: day, endDate: day, days: 1 }
  read.mockRejectedValueOnce(new Error("summary unavailable"))
  setFilters(today)
  flush()
  expect(dashboard.sectionStatus("summary")).toBe("loading")
  await settle()
  expect(dashboard.sectionStatus("summary")).toBe("stale")
  expect(dashboard.sourceRange("summary")).toEqual(range)
  expect(dashboard.sourceRange("models")).toEqual(today)
  await dashboard.refresh()
  flush()
  expect(dashboard.sourceRange("summary")).toEqual(today)
})

it("cancels superseded model, session and forward reads together", async () => {
  const { read, select } = await mount()
  const signals: AbortSignal[] = []
  read.mockImplementation((_url, options) => new Promise((_resolve, reject) => {
    const signal = options!.signal!
    signals.push(signal)
    signal.addEventListener("abort", () => reject(signal.reason), { once: true })
  }))
  await select(day)
  expect(signals).toHaveLength(3)
  expect(signals.every((signal) => !signal.aborted)).toBe(true)
  await select(null)
  expect(signals.every((signal) => signal.aborted)).toBe(true)
})
