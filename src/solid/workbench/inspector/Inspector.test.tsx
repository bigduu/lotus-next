import { render } from "@solidjs/web"
import { flush } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { TokenUsage } from "@shared/types/tokenBudget"
import { Inspector } from "./Inspector"
import { ContextUsageDetails, PrefixCacheDetails } from "./UsageDetails"

vi.mock("@lucide/solid", () => ({ Network: () => null, SlidersHorizontal: () => null, ChartColumn: () => null, Gauge: () => null, ArrowRight: () => null, Copy: () => null, FileDiff: () => null, Pencil: () => null, FolderGit2: () => null, ListChecks: () => null, X: () => null }))
vi.mock("./ActorSnapshotPanel", () => ({ ActorSnapshotPanel: () => null }))
vi.mock("./GoalSection", () => ({ GoalSection: () => null }))

afterEach(() => {
  document.body.replaceChildren()
})

const renderDetails = (usage?: TokenUsage) => {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const dispose = render(() => <PrefixCacheDetails usage={usage} />, container)
  flush()
  return { container, dispose }
}

it("keeps the embedded Inspector within its workbench width", () => {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const dispose = render(() => <Inspector open sessionId={null} onCopySessionId={() => {}} />, container)
  flush()
  expect(container.firstElementChild?.classList.contains("min-w-0")).toBe(true)
  dispose()
})

describe("PrefixCacheDetails", () => {
  it("shows the exact provider split and retained-round status", () => {
    const { container, dispose } = renderDetails({
      systemTokens: 100,
      summaryTokens: 0,
      windowTokens: 900,
      totalTokens: 1_000,
      budgetLimit: 100_000,
      prefixCache: {
        inputTokens: 2_000,
        cacheCreationInputTokens: 500,
        cacheReadInputTokens: 7_500,
        retainedFromPreviousRound: true,
      },
    })

    expect(container.textContent).toContain("Prefix Cache")
    expect(container.textContent).toContain("命中率75%")
    expect(container.textContent).toContain("缓存读取7,500 tokens")
    expect(container.textContent).toContain("Provider 输入10,000 tokens")
    expect(container.textContent).toContain("上一次已完成轮次")

    dispose()
  })

  it("shows raw cache reads without estimating a percentage for old payloads", () => {
    const { container, dispose } = renderDetails({
      systemTokens: 100,
      summaryTokens: 0,
      windowTokens: 900,
      totalTokens: 1_000,
      budgetLimit: 100_000,
      cacheReadInputTokens: 2_100,
    })

    expect(container.textContent).toContain("缓存读取2,100 tokens")
    expect(container.textContent).toContain("Provider 输入等待完整数据")
    expect(container.textContent).toContain("命中率等待精确数据")
    expect(container.textContent).toContain("上方预估总量口径不同")

    dispose()
  })
})

describe("ContextUsageDetails", () => {
  it("uses the effective window and caps only the visual fill above 100%", () => {
    const host = document.createElement("div")
    const dispose = render(() => <ContextUsageDetails usage={{
      systemTokens: 0, summaryTokens: 0, windowTokens: 12_500, totalTokens: 12_500,
      maxContextTokens: 100_000, budgetLimit: 7_000,
      contextPressure: { estimatedInputTokens: 12_500, windowTokens: 10_000, usagePercent: 125, triggerTokens: 8_000 },
    }} />, host)
    flush()
    expect(host.querySelector("summary")?.textContent).toContain("125%")
    expect(host.querySelector<HTMLElement>(".context-meter span")?.style.getPropertyValue("--usage-fill")).toBe("1")
    expect(host.textContent).toContain("自动压缩阈值 80%")
    dispose()
  })

  it("does not interpret a legacy compression budget as the context window", () => {
    const host = document.createElement("div")
    const dispose = render(() => <ContextUsageDetails usage={{
      systemTokens: 0, summaryTokens: 0, windowTokens: 10, totalTokens: 10, budgetLimit: 20,
    }} />, host)
    flush()
    expect(host.querySelector("summary")?.textContent).toContain("容量未知")
    expect(host.querySelector(".context-meter")).toBeNull()
    dispose()
  })

  it("renders every token count with the same value-side unit", () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(() => (
      <ContextUsageDetails usage={{
        systemTokens: 11_472,
        summaryTokens: 123,
        windowTokens: 98_265,
        totalTokens: 109_737,
        maxContextTokens: 1_000_000,
        budgetLimit: 872_000,
        thinkingTokens: 456,
      }} />
    ), container)
    flush()

    const text = container.textContent ?? ""
    expect(text).toContain("上下文估算")
    expect(text).toContain("预估总量109,737 tokens")
    expect(text).toContain("系统提示词11,472 tokens")
    expect(text).toContain("会话窗口98,265 tokens")
    expect(text).toContain("摘要123 tokens")
    expect(text).toContain("推理456 tokens")
    expect(text).toContain("上下文窗口1,000,000 tokens")
    expect(text).not.toContain("总 tokens")
    expect(text).not.toContain("推理 tokens")

    dispose()
  })
})
