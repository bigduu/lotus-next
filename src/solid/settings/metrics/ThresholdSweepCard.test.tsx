import { render } from "@solidjs/web"
import { flush } from "solid-js"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import i18n, { changeLocale } from "@shared/i18n/runtime"
import { apiClient, ApiError, NetworkRequestError } from "@services/api"
import { metricsService, type ThresholdGroup, type ThresholdSweep } from "@services/metrics"
import { createThresholdSweep, type SweepState } from "./createThresholdSweep"
import { ThresholdSweepCard } from "./ThresholdSweepCard"

const group: ThresholdGroup = {
  provider: "p", model: "large", windowTokens: 1_000_000, rounds: 340, epochs: 10,
  currentTriggerRatio: 0.80000000001, observedTriggerTokens: 780000,
  candidates: [
    { triggerRatio: 0.55, triggerTokens: 550000, expectedCompactions: 1, deltaVsCurrentPercent: -18.4 },
    { triggerRatio: 0.7, triggerTokens: 700000, expectedCompactions: 0.8, deltaVsCurrentPercent: -18.2 },
    { triggerRatio: 0.8, triggerTokens: 800000, expectedCompactions: 0.3, deltaVsCurrentPercent: 0 },
    { triggerRatio: 0.95, triggerTokens: 950000, expectedCompactions: 0.1, deltaVsCurrentPercent: 7.1 },
  ],
  recommendation: {
    kind: "band", bestRatio: 0.55, band: { fromRatio: 0.55, toRatio: 0.7 }, savingVsCurrentPercent: 18.4,
  },
}
const thin: ThresholdGroup = {
  ...group, model: "small", rounds: 3, epochs: 1, observedTriggerTokens: null, candidates: [],
  recommendation: { kind: "insufficient_sample", reason: "observed truncation or budget overflow" },
}
const report: ThresholdSweep = {
  range: { startDate: "2026-12-01", endDate: "2026-12-07" },
  scannedAt: "2026-12-07T18:20:00Z", cached: true,
  assumptions: { cacheReadMultiplier: 0.25, cacheWriteMultiplier: 1.5, outputMultiplier: 1, timeAxis: "unavailable" },
  excluded: { callsWithoutEpoch: 2, rowsWithoutWindow: 4 },
  groups: [group],
}

const host = document.createElement("div")
let dispose: () => void
const original = i18n.resolvedLanguage === "en-US" ? "en-US" : "zh-CN"
beforeEach(async () => {
  await changeLocale("en-US", { persist: false })
  document.body.appendChild(host)
})
afterEach(async () => {
  dispose?.()
  host.remove()
  vi.restoreAllMocks()
  await changeLocale(original, { persist: false })
})

function show(state: () => SweepState) {
  dispose = render(() => <ThresholdSweepCard state={state()} />, host)
  flush()
}

it("uses the server band, observed peak, multipliers and signed deltas without a latency column", async () => {
  show(() => ({ status: "ready", report, refreshing: false }))
  expect(host.textContent).toContain("55.0%–70.0% (550K–700K)")
  expect(host.textContent).toContain("18.4%")
  expect(host.textContent).toContain("Median peak 780K")
  expect(host.textContent).toContain("0.25×")
  expect(host.textContent).toContain("1.5×")
  expect(host.textContent).toContain("Skipped calls without an epoch 2")
  expect(host.textContent).not.toContain("Not live")
  expect(host.querySelector("select")).toBeNull()
  expect(host.querySelector("caption")).not.toBeNull()
  expect(host.querySelectorAll("thead th")).toHaveLength(4)
  const rows = host.querySelectorAll("tbody tr")
  expect(rows[0].textContent).toContain("Lowest cost")
  expect(rows[0].textContent).toContain("−18.4%")
  expect(rows[2].textContent).toContain("Current")
  expect(rows[3].textContent).toContain("+7.1%")
  await changeLocale("zh-CN", { persist: false })
  flush()
  expect(host.textContent).toContain("预计可节省 18.4%")
  expect(host.textContent).toContain("阈值不会自动修改")
})

it("selects the most rounds, then shows only the sparse group’s reason and counts", () => {
  show(() => ({ status: "ready", report: { ...report, groups: [thin, group] }, refreshing: false }))
  const select = host.querySelector("select")!
  expect(select.selectedOptions[0].textContent).toContain("large")
  select.selectedIndex = 1
  select.dispatchEvent(new Event("change", { bubbles: true }))
  flush()
  expect(host.textContent).toContain("Rounds 3")
  expect(host.textContent).toContain("Insufficient sample")
  expect(host.textContent).toContain("Truncation or budget overflow")
  expect(host.textContent).not.toContain("Median peak")
  expect(host.querySelector("table")).toBeNull()
})

it("identifies stale empty scans and disabled logging", () => {
  show(() => ({ status: "ready", report: { ...report, stale: true, groups: [], localUsageLoggingEnabled: false }, refreshing: false }))
  expect(host.textContent).toContain("No compression events")
  expect(host.textContent).toContain("Not live")
  expect(host.textContent).toContain("Only existing records")
  expect(host.querySelector("time")?.dateTime).toBe(report.scannedAt)
})

it.each([
  new ApiError("missing", 404, ""),
  new ApiError("method", 405, ""),
  new ApiError("not implemented", 501, ""),
  new NetworkRequestError(),
])(
  "handles unavailable sources once without poll retries or an error banner (%s)", async (error) => {
    const read = vi.spyOn(apiClient, "getOnce").mockRejectedValue(error)
    const sweep = createThresholdSweep()
    show(sweep.state)
    expect(host.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(2)
    await sweep.load(report.range)
    await sweep.load(report.range, true)
    flush()
    expect(read).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledWith("agent/metrics/compression-threshold-sweep?startDate=2026-12-01&endDate=2026-12-07", { signal: expect.any(AbortSignal) })
    expect(host.textContent).toContain("Data source unavailable")
    expect(host.querySelector('[role="alert"]')).toBeNull()
    read.mockResolvedValueOnce(report)
    await sweep.load(report.range)
    flush()
    expect(host.querySelector("table")).not.toBeNull()
  },
)

it("does not show a superseded date range even when its response arrives last", async () => {
  let complete!: (data: ThresholdSweep) => void
  const pending = new Promise<ThresholdSweep>((resolve) => { complete = resolve })
  const read = vi.spyOn(metricsService, "getThresholdSweep")
    .mockReturnValueOnce(pending).mockResolvedValueOnce({ ...report, groups: [] })
  const sweep = createThresholdSweep()
  show(sweep.state)
  const first = sweep.load(report.range)
  await sweep.load({ startDate: "2026-12-08", endDate: "2026-12-08" })
  expect(read.mock.calls[0][1].aborted).toBe(true)
  complete(report)
  await first
  flush()
  expect(host.textContent).toContain("No compression events")
  expect(host.querySelector("table")).toBeNull()
})

it("preserves a selected group across a refresh and never promises a saving when current is already best", async () => {
  const optimal: ThresholdGroup = {
    ...group, model: "optimal", rounds: 120, currentTriggerRatio: 0.55,
    candidates: [{ ...group.candidates[0], deltaVsCurrentPercent: 0 }],
    recommendation: { kind: "band", bestRatio: 0.55, band: { fromRatio: 0.55, toRatio: 0.55 }, savingVsCurrentPercent: 0 },
  }
  vi.spyOn(metricsService, "getThresholdSweep")
    .mockResolvedValueOnce({ ...report, groups: [group, optimal] })
    .mockResolvedValueOnce({ ...report, groups: [{ ...optimal, rounds: 500 }, group] })
  const sweep = createThresholdSweep()
  show(sweep.state)
  await sweep.load(report.range)
  flush()
  const select = host.querySelector("select")!
  select.selectedIndex = 1
  select.dispatchEvent(new Event("change", { bubbles: true }))
  flush()
  expect(host.textContent).toContain("No tested threshold beats the current")
  const refresh = sweep.load(report.range, true)
  flush()
  expect(host.querySelector("section")?.getAttribute("aria-busy")).toBe("true")
  await refresh
  flush()
  expect(host.textContent).toContain("Rounds 500")
  expect(host.querySelector("option:checked")?.textContent).toContain("optimal")
  expect(host.querySelector("tbody")?.textContent).toContain("Current")
  expect(host.querySelector("tbody")?.textContent).toContain("Lowest cost")
  expect(host.textContent).not.toContain("estimated savings")
})

it("keeps a service outage distinct from an unsupported endpoint and polls for recovery", async () => {
  const read = vi.spyOn(apiClient, "getOnce")
    .mockRejectedValueOnce(new ApiError("outage", 503, ""))
    .mockResolvedValueOnce(report)
  const sweep = createThresholdSweep()
  show(sweep.state)
  await sweep.load(report.range)
  flush()
  expect(host.textContent).toContain("Data unavailable")
  await sweep.load(report.range, true)
  flush()
  expect(read).toHaveBeenCalledTimes(2)
  expect(host.querySelector("table")).not.toBeNull()
})
