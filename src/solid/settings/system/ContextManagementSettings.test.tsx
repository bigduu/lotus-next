import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import i18n from "@shared/i18n/runtime"
import type { ContextManagementStrategy, SystemBambooConfig } from "@shared/types/systemConfig"
import type { SaveSystemSection } from "./createSystemConfig"
import { ContextManagementSettings } from "./RuntimeConfigSections"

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
  vi.restoreAllMocks()
  await i18n.changeLanguage("zh-CN")
})

describe("ContextManagementSettings", () => {
  it("defaults to full summaries and explicitly selects a fail-closed retrieval window", async () => {
    const save = vi.fn(async (patch: SystemBambooConfig) => patch)
    await mount({}, save)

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
