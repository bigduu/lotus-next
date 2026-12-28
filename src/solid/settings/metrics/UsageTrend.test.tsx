import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, beforeEach, expect, it } from "vitest"
import { changeLocale } from "@shared/i18n/runtime"
import type { UnifiedTimelinePoint } from "@services/metrics"
import { UsageTrend } from "./UsageTrend"

const host = document.createElement("div")
const days = [
  { date: "2026-12-21", chat_tokens: 2_400, forward_tokens: 900, total_tokens: 3_300, chat_sessions: 2, forward_requests: 7 },
  { date: "2026-12-22", chat_tokens: 100, forward_tokens: 1, total_tokens: 101, chat_sessions: 3, forward_requests: 10 },
]
let dispose: () => void

beforeEach(async () => {
  await changeLocale("en-US", { persist: false })
  document.body.append(host)
})

afterEach(() => {
  dispose()
  host.remove()
})

function show(points: UnifiedTimelinePoint[]) {
  const [metric, setMetric] = createSignal<"tokens" | "requests">("tokens")
  const [day, setDay] = createSignal<string | null>(null)
  dispose = render(() => <UsageTrend points={points} metric={metric()} onMetric={setMetric} day={day()} onDay={setDay} />, host)
  flush()
  return day
}

function click(button: HTMLButtonElement) {
  button.click()
  flush()
}

it("previews focused values and moves between days without changing the selected date", () => {
  const selected = show(days)
  const bars = host.querySelectorAll<HTMLButtonElement>('[role="group"] button')
  expect(bars[0].ariaLabel).toBe("2026-12-21 · Tokens 3,300 · Sessions 2,400 · Forward 900")
  bars[0].focus()
  flush()
  expect(host.querySelector('[role="tooltip"]')?.textContent).toContain("3,300")
  bars[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
  flush()
  expect(document.activeElement).toBe(bars[1])
  expect(host.querySelector('[role="tooltip"]')?.textContent).toContain("101")
  expect(selected()).toBeNull()
  click(bars[1])
  expect(selected()).toBe("2026-12-22")
  expect(bars[1].ariaPressed).toBe("true")
})

it("switches the exact daily table and plot between token and request totals", () => {
  const selected = show(days)
  const cells = () => Array.from(host.querySelectorAll("tbody tr:first-child td"), (cell) => cell.textContent)
  click(host.querySelector<HTMLButtonElement>('button[aria-label="Table"]')!)
  expect(cells()).toEqual(["2026-12-21", "2,400", "900", "3,300"])
  click(host.querySelector<HTMLButtonElement>("tbody button")!)
  expect(selected()).toBe("2026-12-21")
  click(Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "Requests")!)
  expect(cells()).toEqual(["2026-12-21", "2", "7", "9"])
  click(host.querySelector<HTMLButtonElement>('button[aria-label="Chart"]')!)
  const selectedBar = host.querySelector<HTMLButtonElement>('[role="group"] button[aria-pressed="true"]')
  expect(selectedBar?.ariaLabel).toBe("2026-12-21 · Requests 9 · Sessions 2 · Forward 7")
  expect(host.querySelector('[role="group"] button:last-of-type')?.textContent).toContain("13")
})

it("exposes every date in long ranges and previews the exact amount on hover", () => {
  const selected = show(Array.from({ length: 30 }, (_, i) => ({
    ...days[0], date: `2026-12-${String(i + 1).padStart(2, "0")}`,
  })))
  const bars = host.querySelectorAll<HTMLButtonElement>('[role="group"] button')
  expect(bars).toHaveLength(30)
  expect(Array.from(bars).filter((button) => button.tabIndex === 0)).toHaveLength(1)
  bars[18].dispatchEvent(new Event("pointerenter"))
  flush()
  expect(host.querySelector('[role="tooltip"]')?.textContent).toMatch(/^2026-12-19.*2,400.*900.*3,300$/)
  bars[18].dispatchEvent(new Event("pointerleave"))
  flush()
  expect(host.querySelector('[role="tooltip"]')).toBeNull()
  expect(selected()).toBeNull()
})

it("keeps a zero day selectable without showing a false peak", () => {
  const selected = show([{ ...days[0], chat_tokens: 0, forward_tokens: 0, total_tokens: 0 }])
  const bar = host.querySelector<HTMLButtonElement>('[role="group"] button')!
  expect(bar.textContent).toBe("12/21")
  expect(bar.ariaLabel).toMatch(/ 0 .* 0 .* 0$/)
  click(bar)
  expect(selected()).toBe("2026-12-21")
})

it("offers no day controls when no daily values were returned", () => {
  show([])
  expect(host.querySelector('[role="group"]')).toBeNull()
  expect(host.textContent).toContain("No data yet")
})
