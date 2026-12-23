import { resetBackendFeatures, setBackendFeatures } from "@/lib/backendFeatures"
import { apiClient } from "@services/api"
import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import i18n from "@shared/i18n/runtime"
import type { ContextManagementStrategy, SystemBambooConfig } from "@shared/types/systemConfig"
import type { SaveSystemSection } from "./createSystemConfig"
import { ContextManagementSettings } from "./RuntimeConfigSections"
import { sectionEdit } from "./sectionEdits"

vi.mock("../../ui/select", () => ({ Select: () => null }))
vi.mock("../../ui/switch", () => ({
  Switch: (props: { "aria-label": string; checked: boolean; disabled: boolean; onCheckedChange: (checked: boolean) => void }) =>
    <button role="switch" aria-label={props["aria-label"]} aria-checked={props.checked ? "true" : "false"} disabled={props.disabled}
      onClick={() => props.onCheckedChange(!props.checked)} />,
}))

const cleanups: Array<() => void> = []
async function settle(action: () => unknown) {
  await action()
  for (let turn = 0; turn < 4; turn += 1) {
    await Promise.resolve()
    flush()
  }
}

const mount = async (config: SystemBambooConfig, saveSection: SaveSystemSection) => {
  const container = document.body.appendChild(document.createElement("div"))
  const [configuration, update] = createSignal(config)
  const dispose = render(() => <ContextManagementSettings config={configuration()} saveSection={saveSection} />, container)
  cleanups.push(() => { dispose(); container.remove() })
  await settle(() => {})
  return update
}

const choice = (strategy: ContextManagementStrategy) =>
  document.querySelector<HTMLInputElement>(`input[type="radio"][value="${strategy}"]`)!

const saveButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "保存"
  )!

const backgroundToggle = () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="异步生成摘要"]')

const click = async (element: HTMLElement) => {
  await settle(async () => {
    element.click()
  })
}

beforeAll(async () => { await i18n.changeLanguage("zh-CN") })

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  resetBackendFeatures()
  vi.restoreAllMocks()
  await i18n.changeLanguage("zh-CN")
})

describe("ContextManagementSettings", () => {
  it("defaults to retrieval without writing and follows an externally reset strategy", async () => {
    const save = vi.fn()
    const update = await mount({}, save)
    expect(document.querySelector('[role="radiogroup"] input')).toBe(choice("retrieval_window"))
    expect(choice("retrieval_window").checked).toBe(true)
    expect(saveButton().disabled).toBe(true)
    expect(document.body.textContent).toContain("保留已有摘要")
    await settle(() => update({ context_management: { strategy: "summary" } }))
    expect(choice("summary").checked).toBe(true)
    await settle(() => update({ context_management: {} }))
    expect(choice("retrieval_window").checked).toBe(true)
    expect(save).not.toHaveBeenCalled()
  })

  it("offers state-first only when supported and requires explicit readback", async () => {
    const save = vi.fn(async () => ({} as SystemBambooConfig))
    const update = await mount({ context_management: { strategy: "summary" } }, save)
    expect(choice("state_first")).toBeNull()
    await settle(() => setBackendFeatures(["context_state_first"]))
    await click(choice("state_first"))
    await click(saveButton())
    expect(save.mock.calls[0]).toContainEqual({ context_management: {
      strategy: "state_first", retrieval_window: { history_tool_required: true, fallback_strategy: "none" },
    } })
    expect(document.body.textContent).toContain("Bamboo 尚未确认")
    await settle(() => update({ context_management: { strategy: "state_first" }, effective_context_strategy: "state_first" }))
    expect(choice("state_first").checked).toBe(true)
  })

  it("explicitly switches from full summaries to a fail-closed retrieval window", async () => {
    const save = vi.fn(async (patch: SystemBambooConfig) => patch)
    await mount({ context_management: { strategy: "summary" } }, save)

    expect(choice("summary").checked).toBe(true)
    expect(document.querySelectorAll('input[type="radio"]')).toHaveLength(3)
    expect(saveButton().disabled).toBe(true)
    expect(document.body.textContent).toContain("从下一次执行开始生效")

    await click(choice("retrieval_window"))
    expect(choice("summary").checked).toBe(false)
    expect(choice("retrieval_window").checked).toBe(true)
    expect(document.body.textContent).toContain("会先检查原始历史")
    await click(saveButton())

    expect(save.mock.calls[0]?.[0]).toEqual({
      context_management: {
        strategy: "retrieval_window",
        retrieval_window: {
          history_tool_required: true,
          fallback_strategy: "none",
        },
      },
    })
    expect(saveButton().disabled).toBe(true)
  })

  it.each(["summary", "message_summary", "retrieval_window"] as const)(
    "restores the persisted %s strategy without an unsaved change",
    async (strategy) => {
      await mount({ context_management: { strategy } }, vi.fn())

      expect(choice(strategy).checked).toBe(true)
      expect(saveButton().disabled).toBe(true)
    }
  )

  it("saves message summaries and explains the text-only source and retained history", async () => {
    const save = vi.fn(async (patch: SystemBambooConfig) => patch)
    await mount({}, save)

    await click(choice("message_summary"))
    expect(choice("message_summary").checked).toBe(true)
    expect(document.body.textContent).toContain("仅汇总历史用户消息与回复的正文")
    expect(document.body.textContent).toContain("保留当前请求")
    expect(document.body.textContent).toContain("工具调用与结果退出模型上下文")
    expect(document.body.textContent).toContain("原始记录仍保存在会话历史中")
    expect(document.body.textContent).not.toContain("会先检查原始历史")
    await click(saveButton())

    expect(save.mock.calls[0]?.[0]).toEqual({
      context_management: { strategy: "message_summary" },
    })
    expect(saveButton().disabled).toBe(true)
    expect(document.body.textContent).toContain("已保存")
  })

  it("restores full summaries from message summaries", async () => {
    const save = vi.fn(async (patch: SystemBambooConfig) => patch)
    await mount({ context_management: { strategy: "message_summary" } }, save)

    await click(choice("summary"))
    await click(saveButton())

    expect(save.mock.calls[0]?.[0]).toEqual({ context_management: { strategy: "summary" } })
    expect(choice("summary").checked).toBe(true)
    expect(saveButton().disabled).toBe(true)
  })

  it("hides the background summary switch when the server does not expose the flag", async () => {
    await mount({ context_management: { strategy: "message_summary" } }, vi.fn())
    expect(backgroundToggle()).toBeNull()
  })

  it("keeps the background summary setting off until explicitly saved, then saves either value", async () => {
    const save = vi.fn(async (patch: SystemBambooConfig) => patch)
    await mount({ features: { async_message_summary: false }, context_management: { strategy: "message_summary" } }, save)
    expect(backgroundToggle()?.getAttribute("aria-checked")).toBe("false")
    expect(saveButton().disabled).toBe(true)

    for (const enabled of [true, false]) {
      await click(backgroundToggle()!)
      expect(save).toHaveBeenCalledTimes(enabled ? 0 : 1)
      await click(saveButton())
      expect(save).toHaveBeenLastCalledWith({ features: { async_message_summary: enabled } })
      expect(backgroundToggle()?.getAttribute("aria-checked")).toBe(String(enabled))
      expect(saveButton().disabled).toBe(true)
    }
  })

  it("keeps the opt-in unsaved when Bamboo fails to confirm it", async () => {
    const save = vi.fn(async () => ({ features: { async_message_summary: false } }))
    await mount({ features: { async_message_summary: false }, context_management: { strategy: "message_summary" } }, save)
    await click(backgroundToggle()!)
    await click(saveButton())
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("后端未确认异步摘要设置")
    expect(saveButton().disabled).toBe(false)
  })

  it.each([
    ["retrieval_window", {}, "后端未确认检索窗口策略"],
    ["message_summary", {}, "后端未确认消息正文摘要策略"],
    ["message_summary", { context_management: { strategy: "summary" } }, "后端未确认消息正文摘要策略"],
    ["summary", { context_management: { strategy: "retrieval_window" } }, "后端未确认摘要策略"],
  ] as const)(
    "retains the unsaved %s choice when the backend returns %j",
    async (strategy, returned, error) => {
      const save = vi.fn(async () => returned)
      const initial = strategy === "summary" ? "retrieval_window" : "summary"
      await mount({ context_management: { strategy: initial } }, save)

      await click(choice(strategy))
      await click(saveButton())

      expect(choice(strategy).checked).toBe(true)
      expect(saveButton().disabled).toBe(false)
      expect(document.body.textContent).toContain(error)
      expect(document.body.textContent).not.toContain("已保存")
    }
  )

  it("keeps the selected message strategy when an older backend rejects it", async () => {
    const save = vi.fn(async () => {
      throw new Error("Unknown context management strategy: message_summary")
    })
    await mount({}, save)
    await click(choice("message_summary"))
    await click(saveButton())

    expect(choice("message_summary").checked).toBe(true)
    expect(saveButton().disabled).toBe(false)
    expect(document.body.textContent).toContain("Unknown context management strategy")
    expect(document.body.textContent).not.toContain("已保存")
  })

  it("does not accept an unknown backend strategy as confirmation of full summaries", async () => {
    const save = vi.fn(async () => ({
      context_management: { strategy: "future_strategy" },
    } as unknown as SystemBambooConfig))
    await mount({ context_management: { strategy: "message_summary" } }, save)
    await click(choice("summary"))
    await click(saveButton())

    expect(saveButton().disabled).toBe(false)
    expect(document.body.textContent).toContain("后端未确认摘要策略")
    expect(document.body.textContent).not.toContain("已保存")
  })

  it("follows external strategies until edited and saves against the original selection", async () => {
    const save = vi.fn(async (patch: SystemBambooConfig) => patch)
    const update = await mount({}, save)
    await settle(() => update({ context_management: { strategy: "message_summary" } }))
    expect(choice("message_summary").checked).toBe(true)
    await click(choice("retrieval_window"))
    await settle(() => update({ context_management: { strategy: "summary" } }))
    expect(choice("retrieval_window").checked).toBe(true)
    await click(saveButton())
    expect(save).toHaveBeenCalledWith(expect.anything(), { context_management: { strategy: "message_summary" } })
  })

  it("preserves an unsaved choice when another settings section refreshes the shared config", async () => {
    const save = vi.fn(async (patch: SystemBambooConfig) => patch)
    const updateConfig = await mount({}, save)
    await click(choice("message_summary"))

    await settle(async () => {
      updateConfig({ proxy_auth_mode: "auto" })
    })

    expect(choice("message_summary").checked).toBe(true)
    expect(saveButton().disabled).toBe(false)
  })

  it("localizes all three choices in English without changing the persisted selection", async () => {
    await mount({ context_management: { strategy: "message_summary" } }, vi.fn())
    await settle(async () => {
      await i18n.changeLanguage("en-US")
    })

    expect(document.body.textContent).toContain("Full conversation summary")
    expect(document.body.textContent).toContain("Message text summary")
    expect(document.body.textContent).toContain("Exact-history retrieval window")
    expect(document.body.textContent).toContain("Tool calls and results leave the model context")
    expect(choice("message_summary").checked).toBe(true)
  })
})

describe("adaptive retrieval and semantic recovery", () => {
  const adaptive = () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="自适应检索窗口"]')!
  const semantic = () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="语义恢复"]')!
  const rounds = () => document.querySelector<HTMLInputElement>('input[type="number"]')!
  const fill = async (value: string) => settle(() => {
    rounds().value = value
    rounds().dispatchEvent(new Event("input", { bubbles: true }))
  })
  const snapshot = (adaptive_remaining_rounds?: number, semantic_recovery?: boolean): SystemBambooConfig => ({
    context_management: {
      strategy: "retrieval_window",
      retrieval_window: { min_recent_user_turns: 4, fallback_strategy: "summary", adaptive_remaining_rounds, semantic_recovery },
    },
  })
  const model = (status: string) => ({ status, received_bytes: status === "ready" ? 45053742 : 0, total_bytes: 45053742 })

  it("keeps the original field base across watcher updates and strategy switches", async () => {
    vi.spyOn(apiClient, "get").mockResolvedValue(model("ready"))
    const summary = (rounds: number): SystemBambooConfig => ({
      context_management: { ...snapshot(rounds).context_management, strategy: "summary" },
    })
    const save = vi.fn<SaveSystemSection>(async () => snapshot(5))
    const update = await mount(summary(3), save)
    await click(choice("retrieval_window"))
    await fill("5")
    await settle(() => update(summary(8)))
    await click(choice("summary"))
    await click(choice("retrieval_window"))
    await click(choice("summary"))
    await settle(() => update(summary(9)))
    await click(choice("retrieval_window"))
    expect(rounds().value).toBe("5")
    await click(saveButton())
    const [patch, base] = save.mock.calls[0]
    expect(sectionEdit(base!, patch)).toEqual({
      section: "core",
      base: { context_management: { strategy: "summary", retrieval_window: { adaptive_remaining_rounds: 3 } } },
      changes: { context_management: { strategy: "retrieval_window", retrieval_window: { adaptive_remaining_rounds: 5 } } },
    })
  })

  it.each([true, false])("requires history access without resetting the fallback (confirmed=%s)", async (confirmed) => {
    const dormant = {
      strategy: "summary", retrieval_window: { history_tool_required: false, fallback_strategy: "summary" },
    } as const
    const save = vi.fn<SaveSystemSection>(async () => ({
      context_management: { strategy: "retrieval_window", retrieval_window: { ...dormant.retrieval_window, history_tool_required: confirmed } },
    }))
    await mount({ context_management: dormant }, save)
    await click(choice("retrieval_window"))
    await click(saveButton())
    const [patch, base] = save.mock.calls[0]
    expect(sectionEdit(base!, patch)).toEqual({
      section: "core",
      base: { context_management: { strategy: "summary", retrieval_window: { history_tool_required: false } } },
      changes: { context_management: { strategy: "retrieval_window", retrieval_window: { history_tool_required: true } } },
    })
    expect(saveButton().disabled).toBe(confirmed)
    if (!confirmed) expect(document.body.textContent).toContain("后端未确认检索窗口设置")
  })

  it.each([undefined, 0, 6])("guards the expected rounds on opt-in and rejects %s on readback", async (actual) => {
    vi.spyOn(apiClient, "get").mockResolvedValue(model("ready"))
    const save = vi.fn<SaveSystemSection>(async () => snapshot(actual, true))
    await mount(snapshot(3), save)
    await click(semantic())
    await click(saveButton())
    const [patch, base] = save.mock.calls[0]
    expect(sectionEdit(base!, patch)).toEqual({
      section: "core",
      base: { context_management: { strategy: "retrieval_window", retrieval_window: { adaptive_remaining_rounds: 3, semantic_recovery: null } } },
      changes: { context_management: { strategy: "retrieval_window", retrieval_window: { adaptive_remaining_rounds: 3, semantic_recovery: true } } },
    })
    expect(document.body.textContent).toContain("后端未确认检索窗口设置")
    expect(document.body.textContent).not.toContain("已保存")
    expect(saveButton().disabled).toBe(false)
  })

  it("waits for an explicit download, preserves the draft and saves only changed fields", async () => {
    const read = vi.spyOn(apiClient, "get").mockResolvedValue(model("missing"))
    const install = vi.spyOn(apiClient, "postOnce").mockResolvedValue(model("ready"))
    const save = vi.fn(async () => snapshot(5, true))
    const update = await mount(snapshot(), save)
    expect(adaptive().getAttribute("aria-checked")).toBe("false")
    expect(semantic().disabled).toBe(true)
    expect(read).not.toHaveBeenCalled()
    await click(adaptive())
    expect(rounds().value).toBe("3")
    await fill("5")
    expect(semantic().disabled).toBe(true)
    expect(install).not.toHaveBeenCalled()
    await click([...document.querySelectorAll("button")].find((target) => target.textContent === "下载模型")!)
    expect(install).toHaveBeenCalledWith("plugins/models/minilm/install", undefined, { signal: expect.anything() })
    expect(semantic().disabled).toBe(false)
    expect(semantic().getAttribute("aria-checked")).toBe("false")
    await click(semantic())
    await settle(() => update(snapshot(8)))
    expect(rounds().value).toBe("5")
    expect(save).not.toHaveBeenCalled()
    await click(saveButton())
    expect(save).toHaveBeenCalledWith({
      context_management: { strategy: "retrieval_window", retrieval_window: { adaptive_remaining_rounds: 5, semantic_recovery: true } },
    }, snapshot())
    expect(saveButton().disabled).toBe(true)
    expect(rounds().value).toBe("5")
  })

  it("validates the full u16 range and allows adaptive mode alone", async () => {
    vi.spyOn(apiClient, "get").mockRejectedValue(new Error("offline"))
    const save = vi.fn(async () => snapshot(65535))
    await mount(snapshot(), save)
    await click(adaptive())
    for (const input of ["", "0", "-2", "2.5", "65536"]) {
      await fill(input)
      expect(saveButton().disabled).toBe(true)
      expect(document.body.textContent).toContain("请输入 1 到 65535 之间的整数")
    }
    await fill("1")
    expect(saveButton().disabled).toBe(false)
    await fill("65535")
    expect(semantic().disabled).toBe(true)
    await click(saveButton())
    expect(save).toHaveBeenCalledWith({
      context_management: { strategy: "retrieval_window", retrieval_window: { adaptive_remaining_rounds: 65535 } },
    }, snapshot())
    expect(saveButton().disabled).toBe(true)
  })

  it("can disable semantic recovery when unavailable and accepts omitted false/null on readback", async () => {
    vi.spyOn(apiClient, "get").mockRejectedValue(new Error("offline"))
    const save = vi.fn().mockResolvedValueOnce(snapshot(4)).mockResolvedValueOnce(snapshot())
    await mount(snapshot(4, true), save)
    expect(semantic().disabled).toBe(false)
    await click(semantic())
    await click(saveButton())
    expect(save.mock.calls[0][0].context_management.retrieval_window).toEqual({ semantic_recovery: false })
    expect(saveButton().disabled).toBe(true)
    await click(adaptive())
    await click(saveButton())
    expect(save.mock.calls[1][0].context_management.retrieval_window).toEqual({ adaptive_remaining_rounds: null, semantic_recovery: false })
    expect(saveButton().disabled).toBe(true)
    expect(semantic().disabled).toBe(true)
    expect(rounds()).toBeNull()
  })

  it("disables both settings together and rejects stale confirmation", async () => {
    vi.spyOn(apiClient, "get").mockResolvedValue(model("invalid"))
    const save = vi.fn(async () => snapshot(7, true))
    await mount(snapshot(7, true), save)
    await click(adaptive())
    expect(semantic().getAttribute("aria-checked")).toBe("false")
    await click(saveButton())
    expect(save).toHaveBeenCalledWith({
      context_management: { strategy: "retrieval_window", retrieval_window: { adaptive_remaining_rounds: null, semantic_recovery: false } },
    }, snapshot(7, true))
    expect(document.body.textContent).toContain("后端未确认检索窗口设置")
    expect(saveButton().disabled).toBe(false)
  })

  it("also guards existing rounds when activating a dormant semantic configuration", async () => {
    vi.spyOn(apiClient, "get").mockResolvedValue(model("ready"))
    const save = vi.fn<SaveSystemSection>(async () => snapshot(undefined, true))
    const dormant = { ...snapshot(3, true).context_management, strategy: "summary" } as const
    await mount({ context_management: dormant }, save)
    await click(choice("retrieval_window"))
    await click(saveButton())
    expect(save).toHaveBeenCalledWith({
      context_management: { strategy: "retrieval_window", retrieval_window: { adaptive_remaining_rounds: 3, semantic_recovery: true } },
    }, { context_management: dormant })
    expect(document.body.textContent).toContain("后端未确认检索窗口设置")
    expect(saveButton().disabled).toBe(false)
  })

  it("blocks activating a dormant semantic configuration until the model is ready or turned off", async () => {
    vi.spyOn(apiClient, "get").mockResolvedValue(model("missing"))
    const save = vi.fn(async () => snapshot(3))
    const config = snapshot(3, true)
    await mount({ context_management: { ...config.context_management, strategy: "summary" } }, save)
    await click(choice("retrieval_window"))
    expect(semantic().disabled).toBe(false)
    expect(saveButton().disabled).toBe(true)
    await click(semantic())
    expect(saveButton().disabled).toBe(false)
    await click(saveButton())
    expect(save).toHaveBeenCalledWith({
      context_management: { strategy: "retrieval_window", retrieval_window: { semantic_recovery: false } },
    }, { context_management: { ...config.context_management, strategy: "summary" } })
  })

  it("rechecks readiness if a refresh fails before a new opt-in is saved", async () => {
    vi.spyOn(apiClient, "get").mockResolvedValueOnce(model("ready")).mockRejectedValueOnce(new Error("offline"))
    await mount(snapshot(3), vi.fn())
    await click(semantic())
    expect(saveButton().disabled).toBe(false)
    await click(document.querySelector<HTMLButtonElement>('[aria-label="刷新模型状态"]')!)
    expect(saveButton().disabled).toBe(true)
    expect(semantic().disabled).toBe(false)
  })

  it("does not report success when an older server silently drops semantic recovery", async () => {
    vi.spyOn(apiClient, "get").mockResolvedValue(model("ready"))
    const save = vi.fn(async () => snapshot(3))
    await mount(snapshot(3), save)
    await click(semantic())
    await click(saveButton())
    expect(document.body.textContent).toContain("后端未确认检索窗口设置")
    expect(saveButton().disabled).toBe(false)
    await settle(() => i18n.changeLanguage("en-US"))
    expect(document.body.textContent).toContain("Semantic recovery")
    expect(document.body.textContent).toContain("Model ready")
  })
})
