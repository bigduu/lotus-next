import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"
import { appStore } from "@shared/store/appStore/state"
import { metricsService } from "@services/metrics"
import { orchestrationClient } from "@services/chat/orchestration"
import type { ChatItem } from "@shared/types/chatMessages"
import type { TokenUsage } from "@shared/types/tokenBudget"
import { groupSessionFileChanges } from "@/lib/sessionFileChanges"
import { Inspector } from "./Inspector"
import { ContextUsageDetails, PrefixCacheDetails } from "./UsageDetails"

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

it("shows one session status and opens the full working directory from the header", () => {
  const original = appStore.getState()
  const session: ChatItem = {
    id: "root", title: "Check startup", kind: "root", activity: "running", createdAt: 1, messages: [],
    config: { systemPromptId: "", baseSystemPrompt: "", lastUsedEnhancedPrompt: null, model: "fixture-model" },
  }
  vi.spyOn(metricsService, "getSessionDetail").mockResolvedValue(null)
  vi.spyOn(orchestrationClient, "read").mockResolvedValue(undefined)
  appStore.setState({ chats: [session], loadTaskList: vi.fn().mockResolvedValue(null) })
  const host = document.body.appendChild(document.createElement("div"))
  const edit = vi.fn()
  const dispose = render(() => <Inspector open sessionId="root" workspace={"C:\\work\\lotus"} onEditWorkspace={edit} onCopySessionId={() => {}} />, host)
  try {
    flush()
    const header = () => host.querySelector("[data-inspector-session]")!
    expect(header().querySelector("h2")?.textContent).toBe("Check startup")
    expect(header().querySelector("h3")?.textContent).toBe("主会话")
    expect(header().textContent).toContain("fixture-model")
    expect(host.querySelector("[data-organization]")?.textContent?.match(/运行中/g)).toHaveLength(1)
    appStore.setState({ chats: [{ ...session, activity: "waiting_user" }] })
    flush()
    expect(header().textContent).toContain("等待中")
    expect(header().textContent).not.toContain("运行中")
    const folder = header().querySelector("button")!
    const directory = host.querySelector<HTMLDetailsElement>(".inspector-directory")!
    directory.scrollIntoView = vi.fn()
    expect(folder.textContent).toBe("lotus")
    expect(directory.open).toBe(false)
    folder.click()
    expect(directory.open).toBe(true)
    expect(directory.querySelector("code")?.textContent).toBe("C:\\work\\lotus")
    host.querySelector<HTMLButtonElement>(".inspector-action")!.click()
    expect(edit).toHaveBeenCalledOnce()
  } finally {
    dispose()
    appStore.setState(original, true)
    vi.restoreAllMocks()
  }
})

it("starts each session with the task list open and keeps progress available while collapsed", () => {
  const original = appStore.getState()
  vi.spyOn(metricsService, "getSessionDetail").mockResolvedValue(null)
  const plan = {
    title: "Startup", created_at: "", updated_at: "",
    items: [
      { id: "a", description: "Reproduce", status: "completed" as const, depends_on: [], notes: "" },
      { id: "b", description: "Verify", status: "in_progress" as const, depends_on: [], notes: "" },
      { id: "c", description: "Release", status: "blocked" as const, depends_on: ["a", "b"], notes: "" },
    ],
  }
  appStore.setState({ taskLists: {
    first: { ...plan, session_id: "first" },
    second: { ...plan, session_id: "second", items: [plan.items[0]] },
  } })
  const [session, select] = createSignal("first")
  const host = document.body.appendChild(document.createElement("div"))
  const dispose = render(() => <Inspector open sessionId={session()} onCopySessionId={() => {}} />, host)
  try {
    flush()
    const toggle = () => host.querySelector<HTMLButtonElement>("[data-inspector-tasks]")!
    expect(toggle().getAttribute("aria-expanded")).toBe("true")
    const rows = host.querySelectorAll("li")
    expect(rows[0].textContent).toContain("✓")
    expect(rows[1].textContent).toContain("进行中")
    expect(rows[2].textContent).toContain("Verify")
    expect(rows[2].textContent).not.toContain("Reproduce")
    toggle().click()
    flush()
    expect(toggle().textContent).toContain("1 / 3")
    expect(host.textContent).not.toContain("Verify")
    select("second")
    flush()
    expect(toggle().textContent).toContain("1 / 1")
    expect(host.querySelector("li")?.textContent).toContain("Reproduce")
  } finally {
    dispose()
    appStore.setState(original, true)
    vi.restoreAllMocks()
  }
})

it("distinguishes matching filenames and opens the requested file in Review", () => {
  const groups = groupSessionFileChanges(["src/page.ts", "tests/page.ts"].map((file_path, index) => ({
    id: file_path,
    payload: { operation: "edit", file_path, diff: { unified: "", added_lines: 3 + index, removed_lines: 1 } },
  })), "/repo")
  const review = vi.fn()
  const host = document.body.appendChild(document.createElement("div"))
  const dispose = render(() => <Inspector open sessionId={null} workspace="/repo" fileChangeGroups={groups}
    onOpenReview={review} onCopySessionId={() => {}} />, host)
  try {
    flush()
    const files = host.querySelector<HTMLDetailsElement>(".inspector-files")!
    const summary = files.querySelector("summary")!
    expect(files.open).toBe(true)
    expect(summary.textContent).toContain("+7")
    expect(summary.textContent).toContain("−2")
    const rows = files.querySelectorAll("button")
    expect(rows[0].textContent).toContain("src")
    expect(rows[1].textContent).toContain("page.ts")
    expect(rows[1].textContent).toContain("tests")
    expect(rows[1].textContent).toContain("+4")
    rows[1].click()
    expect(review).toHaveBeenCalledWith("file:/repo/tests/page.ts")
    summary.click()
    expect(files.open).toBe(false)
    host.querySelector<HTMLButtonElement>(".inspector-review")!.click()
    expect(review).toHaveBeenLastCalledWith()
  } finally {
    dispose()
  }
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
