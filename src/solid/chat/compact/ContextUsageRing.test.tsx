import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { changeLocale } from "@shared/i18n/runtime"
import type { PrefixCacheUsage, TokenUsage } from "@shared/types/tokenBudget"
import { ContextUsageRing } from "./ContextUsageRing"

const baseUsage: TokenUsage = {
  totalTokens: 10_000, maxContextTokens: 100_000, budgetLimit: 100_000,
  systemTokens: 500, summaryTokens: 0, windowTokens: 9_500,
}
const prefixCache: PrefixCacheUsage = {
  inputTokens: 2_000, cacheCreationInputTokens: 500, cacheReadInputTokens: 7_500,
}
let cleanup: (() => void) | undefined

afterEach(() => {
  cleanup?.()
  vi.restoreAllMocks()
})

function mount(initial: Partial<TokenUsage> = {}) {
  const host = document.body.appendChild(document.createElement("div"))
  const [usage, setUsage] = createSignal<TokenUsage>({ ...baseUsage, ...initial })
  const onClick = vi.fn()
  const dispose = render(() => <ContextUsageRing usage={usage()} onClick={onClick} />, host)
  flush()
  cleanup = () => { dispose(); host.remove() }
  return {
    badge: () => host.querySelector("[data-prefix-cache]"),
    button: () => host.querySelector("button")!,
    onClick,
    update: (next: Partial<TokenUsage>) => {
      setUsage({ ...baseUsage, ...next })
      flush()
    },
  }
}

it("shows the exact current-session cache rate and opens context details", () => {
  const view = mount({ prefixCache })
  expect(view.badge()?.textContent).toBe("Cache 75%")
  expect(view.button().title).toContain("7,500 cache-read / 10,000 provider input")
  view.button().click()
  expect(view.onClick).toHaveBeenCalledOnce()
})

it("updates the exact cache label and visual share together, including zero and missing data", () => {
  const view = mount({ prefixCache })
  const fill = () => view.badge()?.querySelector<HTMLElement>(".usage-fill")
  const original = fill()
  expect(original?.style.getPropertyValue("--usage-fill")).toBe("0.75")
  view.update({ prefixCache: { ...prefixCache, cacheReadInputTokens: 0 } })
  expect(view.badge()?.textContent).toBe("Cache 0%")
  expect(fill()).toBe(original)
  expect(fill()?.style.getPropertyValue("--usage-fill")).toBe("0")
  view.update({ cacheReadInputTokens: 50 })
  expect(view.badge()?.textContent).toBe("Cache --")
  expect(fill()).toBeNull()
})

it("keeps the compact badge rate-focused for compatibility payloads", () => {
  const view = mount()
  expect(view.badge()).toBeNull()
  view.update({ totalTokens: 1_000, cacheReadInputTokens: 1_500 })
  expect(view.badge()?.textContent).toBe("Cache --")
  expect(view.button().title).toContain("未提供命中率分母")
  expect(view.button().title).toContain("1,500 tokens")
})

it("shows the backend pressure and trigger against the effective window", () => {
  const view = mount({ prefixCache, contextPressure: {
    estimatedInputTokens: 78_990, windowTokens: 96_000, usagePercent: 82.3, triggerTokens: 76_800,
  } })
  expect(view.button().textContent).toContain("82%")
  expect(view.button().title).toContain("78,990")
  expect(view.button().title).toContain("96,000")
  expect(view.button().title).toContain("80%")
  expect(view.button().title).toContain("76,800")
  expect(view.button().querySelector("circle.text-destructive")).not.toBeNull()
  expect(view.badge()?.textContent).toBe("Cache 75%")
})

it("identifies a retained cache value as the previous completed round", () => {
  const view = mount({ prefixCache: {
    inputTokens: 2_000, cacheCreationInputTokens: 0, cacheReadInputTokens: 8_000, retainedFromPreviousRound: true,
  } })
  expect(view.badge()?.textContent).toBe("Cache 80%")
  expect(view.button().title).toContain("上一次已完成轮次")
})

it("localizes the complete tooltip and counts using the selected locale", async () => {
  vi.spyOn(window.navigator, "language", "get").mockReturnValue("fr-FR")
  const view = mount({ prefixCache })
  try {
    await changeLocale("en-US", { persist: false })
    flush()
    expect(view.button().title).toContain("7,500 cache-read / 10,000 provider input")
    expect(view.button().title).not.toMatch(/[（），；]/)
    await changeLocale("zh-CN", { persist: false })
    flush()
    expect(view.button().title).toContain("（")
  } finally {
    await changeLocale("zh-CN", { persist: false })
    flush()
  }
})
