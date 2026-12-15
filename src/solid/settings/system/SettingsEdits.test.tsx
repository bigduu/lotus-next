import { render } from "@solidjs/web"
import { flush, Show } from "solid-js"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import i18n from "@shared/i18n/runtime"
import { publishSettingsChange } from "@services/config/settingsChanges"
import { createSystemConfig } from "./createSystemConfig"
import { MemorySettings, ProxySettings } from "./RuntimeConfigSections"
import { sectionEdit } from "./sectionEdits"

const { read, patch } = vi.hoisted(() => ({ read: vi.fn(), patch: vi.fn() }))
vi.mock("@services/api", () => ({
  apiClient: { get: read, patch },
  isApiError: (error: { status?: number }) => !!error.status,
  getErrorMessage: (error: Error) => error.message,
}))
vi.mock("@services/common/ServiceFactory", () => ({ serviceFactory: {} }))
vi.mock("../../ui/select", () => ({ Select: () => null }))
vi.mock("../../ui/switch", () => ({
  Switch: (props: { checked: boolean; onCheckedChange: (checked: boolean) => void }) =>
    <button role="switch" aria-checked={props.checked ? "true" : "false"} onClick={() => props.onCheckedChange(!props.checked)} />,
}))

let dispose: () => void
const settle = async () => {
  for (let i = 0; i < 12; i++) { await Promise.resolve(); flush() }
}
const snapshot = (seconds: number, enabled = true) => ({
  memory: { auto_dream_enabled: enabled, auto_dream_interval_secs: seconds }, model_limits: [{ model_pattern: "*" }],
})
async function mount() {
  vi.useFakeTimers()
  read.mockResolvedValue(snapshot(1800))
  dispose = render(() => {
    const system = createSystemConfig(() => true)
    return <Show when={system.config()}>{(config) =>
      <MemorySettings config={config()} saveSection={system.saveSection} />}</Show>
  }, document.body)
  await settle()
}
const save = () => [...document.querySelectorAll("button")].find((item) => item.textContent === "保存")!.click()
const field = () => document.querySelector("input")!
const refresh = async () => {
  read.mockResolvedValue(snapshot(3600))
  publishSettingsChange({ type: "config.changed", section: "memory" })
  await vi.advanceTimersByTimeAsync(150)
  await settle()
}
beforeAll(async () => { await i18n.changeLanguage("zh-CN") })
afterEach(() => { dispose?.(); document.body.replaceChildren(); vi.useRealTimers(); vi.resetAllMocks() })

describe("live settings", () => {
  it("keeps the draft toggle, refreshes the interval and only sends the toggle", async () => {
    await mount()
    document.querySelector<HTMLButtonElement>('[role="switch"]')!.click()
    await settle()
    await refresh()
    expect(field().value).toBe("3600")
    read.mockResolvedValue(snapshot(3600, false))
    save()
    await settle()
    expect(patch).toHaveBeenCalledWith("/bamboo/config/sections/memory", {
      base: { auto_dream_enabled: true }, changes: { auto_dream_enabled: false },
    })
    expect(field().value).toBe("3600")
  })

  it("preserves the real edit base and draft when the same field conflicts", async () => {
    await mount()
    field().value = "7200"
    field().dispatchEvent(new Event("input", { bubbles: true }))
    await settle()
    await refresh()
    patch.mockRejectedValueOnce({ status: 409 })
    save()
    await settle()
    expect(patch).toHaveBeenCalledWith("/bamboo/config/sections/memory", {
      base: { auto_dream_interval_secs: 1800 }, changes: { auto_dream_interval_secs: 7200 },
    })
    expect(field().value).toBe("7200")
    expect(document.body.textContent).toContain("草稿已保留")
  })

  it("keeps the original field base when the file is reset during an edit", async () => {
    await mount()
    document.querySelector<HTMLButtonElement>('[role="switch"]')!.click()
    await settle()
    read.mockResolvedValue({ memory: null })
    publishSettingsChange({ type: "config.changed", section: "memory" })
    await vi.advanceTimersByTimeAsync(150)
    await settle()
    save()
    await settle()
    expect(patch).toHaveBeenCalledWith("/bamboo/config/sections/memory", {
      base: { auto_dream_enabled: true }, changes: { auto_dream_enabled: false },
    })
  })

  it("displays unset proxies as blank but preserves their original edit bases", async () => {
    read.mockResolvedValue({ https_proxy: null })
    dispose = render(() => {
      const system = createSystemConfig(() => true)
      return <Show when={system.config()}>{(config) =>
        <ProxySettings config={config()} saveSection={system.saveSection} />}</Show>
    }, document.body)
    await settle()
    const [http, https] = document.querySelectorAll("input")
    expect([http.value, https.value]).toEqual(["", ""])
    http.value = "http://proxy.example:8080"
    https.value = "https://proxy.example:8080"
    for (const input of [http, https]) input.dispatchEvent(new Event("input", { bubbles: true }))
    await settle()
    save()
    await settle()
    expect(patch).toHaveBeenCalledWith("/bamboo/config/sections/core", {
      base: { http_proxy: null, https_proxy: null },
      changes: { http_proxy: "http://proxy.example:8080", https_proxy: "https://proxy.example:8080" },
    })
  })

  it("projects nested paths without echoing unrelated credentials or model limits", () => {
    expect(sectionEdit({ http_proxy: "a", https_proxy: "b", api_key: "secret" }, { http_proxy: "c" }))
      .toEqual({ section: "core", base: { http_proxy: "a" }, changes: { http_proxy: "c" } })
    expect(sectionEdit({ tools: {} }, { tools: { disabled: ["fetch"] } }))
      .toEqual({ section: "tools-skills", base: { tools: { disabled: null } }, changes: { tools: { disabled: ["fetch"] } } })
    expect(sectionEdit({}, { memory: { auto_dream_enabled: false } }))
      .toEqual({ section: "memory", base: null, changes: { auto_dream_enabled: false } })
  })
})
