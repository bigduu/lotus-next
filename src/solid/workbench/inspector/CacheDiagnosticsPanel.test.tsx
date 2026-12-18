import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { ApiError, apiClient } from "@services/api"
import { getCacheDiagnostics, type CacheCall, type CacheDiagnostics } from "@services/metrics/cacheDiagnostics"
import { CacheDiagnosticsPanel } from "./CacheDiagnosticsPanel"

const call: CacheCall = {
  ended_at: "2026-01-02T10:00:00Z", status: "success", transition: "first_observation",
  input: 100, read: 0, creation: null, write: 15, read_drop: null,
  first_changed_section: null, reset: null, policy_changed: null, effort_changed: null,
}
const page: CacheDiagnostics = { schema_version: 1, session_id: "one", enabled: true, partial: false, calls: [call] }
const host = document.createElement("div")
let dispose: () => void
afterEach(() => { dispose?.(); host.remove(); vi.restoreAllMocks() })

function mount() {
  const [id, setId] = createSignal("one")
  const [running, setRunning] = createSignal(false)
  document.body.append(host)
  dispose = render(() => <CacheDiagnosticsPanel sessionId={id()} running={running()} />, host)
  flush()
  const panel = host.querySelector("details")!
  const toggle = (open: boolean) => {
    panel.open = open
    panel.dispatchEvent(new Event("toggle"))
    flush()
  }
  return { setId, setRunning, toggle }
}
const shows = (value: string) => vi.waitFor(() => {
  flush()
  expect(host.textContent).toContain(value)
})

it("loads on expansion and refreshes on completion with explicit zero distinct from unknown", async () => {
  const request = vi.spyOn(apiClient, "getOnce").mockResolvedValueOnce(page).mockResolvedValueOnce({ ...page, calls: [] })
  const { toggle, setRunning } = mount()
  expect(request).not.toHaveBeenCalled()
  toggle(true)
  await shows("缓存读取0")
  expect(host.textContent).toContain("缓存创建—")
  expect(host.textContent).toContain("服务商上报写入15")
  expect(host.textContent).toContain("0%")
  setRunning(true)
  flush()
  setRunning(false)
  await shows("暂无本地模型调用记录")
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[0]?.[0]).toBe("sessions/one/cache-diagnostics")
})

it("aborts on session change and close, ignoring a late response", async () => {
  let resolve!: (value: CacheDiagnostics) => void
  const request = vi.spyOn(apiClient, "getOnce").mockReturnValueOnce(new Promise<CacheDiagnostics>(done => { resolve = done }))
    .mockResolvedValueOnce({ ...page, session_id: "two", enabled: false })
  const { toggle, setId } = mount()
  toggle(true)
  setId("two")
  await shows("Bamboo 未启用本地追踪")
  expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  resolve(page)
  await Promise.resolve()
  flush()
  expect(host.textContent).not.toContain("首次观测")
  toggle(false)
  expect(request.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
})

it("rejects mismatched data and retries against an older server", async () => {
  vi.spyOn(apiClient, "getOnce").mockResolvedValueOnce({ ...page, session_id: "other" })
    .mockRejectedValueOnce(new ApiError("unknown", 404, "Not Found"))
  mount().toggle(true)
  await shows("无法加载缓存诊断")
  host.querySelector("button")!.click()
  await shows("当前会话或 Bamboo 版本不支持诊断")
  expect(host.textContent).not.toContain("首次观测")
})

it("checks counters and encodes session IDs", async () => {
  const request = vi.spyOn(apiClient, "getOnce").mockResolvedValueOnce({
    ...page, session_id: "会 话", calls: [{ ...call, read: 101, creation: -1, write: 1.1, read_drop: 4 }],
  })
  const response = await getCacheDiagnostics("会 话", new AbortController().signal)
  expect(request.mock.calls[0]?.[0]).toContain(encodeURIComponent("会 话"))
  expect(response?.calls[0]).toMatchObject({ read: null, creation: null, write: null, read_drop: null })
})

it("maps calls in order to a single strip with separate zero and unknown states", async () => {
  const reads = [null, 0, 1, 49, 50, 79, 80, 100]
  vi.spyOn(apiClient, "getOnce").mockResolvedValueOnce({ ...page, calls: reads.map(read => ({ ...call, read })) })
  mount().toggle(true)
  await shows("缓存读取100")
  const buttons = [...host.querySelectorAll<HTMLButtonElement>(".cache-call")]
  expect(buttons.map(button => button.dataset.band)).toEqual(["unknown", "zero", "low", "low", "medium", "medium", "high", "high"])
  expect(buttons.at(-1)?.getAttribute("aria-pressed")).toBe("true")
  buttons[0]!.click()
  await shows("缓存读取—")
  expect(host.querySelector<HTMLButtonElement>('[aria-label="上一次调用"]')?.disabled).toBe(true)
  host.querySelector<HTMLButtonElement>('[aria-label="下一次调用"]')!.click()
  await shows("缓存读取0")
  expect(host.querySelector(".cache-details b")?.textContent).toBe("0%")
})

it("keeps displayed shares on the same side of a color threshold after rounding", async () => {
  vi.spyOn(apiClient, "getOnce").mockResolvedValueOnce({
    ...page, calls: [1, 4999, 7999, 9999].map(read => ({ ...call, input: 10000, read })),
  })
  mount().toggle(true)
  await shows("缓存读取9,999")
  const labels = [...host.querySelectorAll<HTMLButtonElement>(".cache-call")].map(button => button.title.split(" · ").at(-1))
  expect(labels).toEqual(["<0.1%", "<50%", "<80%", "<100%"])
})
